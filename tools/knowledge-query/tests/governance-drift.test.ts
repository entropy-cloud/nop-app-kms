// tests/governance-drift.test.ts — WI3 Phase 2 proof: checkDrift produces
// analysis-finding objects for all three finding kinds (stale-anchor on fingerprint
// mismatch, absent-fingerprint as degraded-mode visibility, broken-link for
// resolved=0/self links and vanished targets), findings dedup to identical ids on
// re-run (content-addressed idempotence), findings are retrievable by type filter, and
// the governance CLI exits honestly: 0 on transition success / clean drift /
// absent-fingerprint-only, 1 on actionable findings and on the illegal-transition
// error path.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { KnowledgeObjectStore } from '../src/knowledge-objects.ts';
import { checkDrift } from '../src/governance.ts';

const pexec = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const CLI = path.join(PKG, 'src', 'governance-cli.ts');

const T0 = '2026-12-18T00:00:00.000Z';

function fixture(t: any): { store: KnowledgeObjectStore; dbPath: string; blobRoot: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-drift-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const dbPath = path.join(root, '_state', 'ko.sqlite');
  const blobRoot = path.join(root, '_state', 'blobs');
  const store = new KnowledgeObjectStore(dbPath, blobRoot);
  t.after(() => {
    store.close();
  });
  return { store, dbPath, blobRoot };
}

const PROV = {
  sourcePath: 'docs/demo.md',
  contentHash: 'b'.repeat(64),
  capturedAt: T0,
  producer: 'test-fixture',
} as const;

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout } = await pexec(process.execPath, [CLI, ...args], { cwd: PKG });
    return { code: 0, stdout, stderr: '' };
  } catch (e: any) {
    return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

void test('stale and absent-fingerprint anchors produce the exact finding kinds', (t) => {
  const { store } = fixture(t);
  const good = store.put({
    type: 'requirement',
    title: 'anchor-good',
    status: 'draft',
    provenance: PROV,
    body: 'good anchor',
    anchors: [
      {
        kind: 'code-symbol',
        ref: 'nop-code:Demo.Symbol',
        graphFingerprint: 'fp-1',
        confidence: 'exact',
      },
    ],
  }).object;
  const stale = store.put({
    type: 'requirement',
    title: 'anchor-stale',
    status: 'draft',
    provenance: PROV,
    body: 'stale anchor',
    anchors: [
      {
        kind: 'code-symbol',
        ref: 'nop-code:Demo.Old',
        graphFingerprint: 'fp-old',
        confidence: 'exact',
      },
    ],
  }).object;
  const absent = store.put({
    type: 'requirement',
    title: 'anchor-absent',
    status: 'draft',
    provenance: PROV,
    body: 'absent fingerprint anchor',
    anchors: [{ kind: 'resource-path', ref: 'vfs:/demo/path', confidence: 'heuristic' }],
  }).object;

  const env = checkDrift(store, { currentFingerprint: 'fp-1', capturedAt: T0 });
  const kinds = env.findings.map((f) => f.kind).sort();
  assert.deepEqual(kinds, ['absent-fingerprint', 'stale-anchor']);
  assert.equal(env.minted, 2);
  assert.equal(env.deduped, 0);
  assert.deepEqual(env.byKind, { 'stale-anchor': 1, 'absent-fingerprint': 1, 'broken-link': 0 });
  // actionable = stale-anchor only; absent-fingerprint is degraded-mode visibility
  assert.deepEqual(
    env.actionable.map((f) => f.kind),
    ['stale-anchor'],
  );

  // findings are objects retrievable by type filter, with observed-vs-expected in body
  const findings = store.list({ type: 'analysis-finding' });
  assert.equal(findings.length, 2);
  const staleFinding = findings.find(
    (f) => f.provenance.producer === 'wi3-drift' && f.body.includes('stale-anchor'),
  )!;
  assert.ok(staleFinding);
  const body = JSON.parse(staleFinding.body);
  assert.equal(body.observed, 'fp-old');
  assert.equal(body.expected, 'fp-1');
  assert.deepEqual(body.objectIds, [stale.id]);
  assert.ok(findings.every((f) => f.provenance.sourcePath.startsWith('ko-scan:')));
  assert.ok(findings.every((f) => f.provenance.producer === 'wi3-drift'));
  assert.ok(stale.id && absent.id && good.id);
});

void test('broken links (unresolved, self-link, vanished target) become broken-link findings', (t) => {
  const { store } = fixture(t);
  const target = store.put({
    type: 'requirement',
    title: 'link-target',
    status: 'draft',
    provenance: PROV,
    body: 'target',
  }).object;
  const linker = store.put({
    type: 'requirement',
    title: 'link-source',
    status: 'draft',
    provenance: PROV,
    body: 'links to a missing target and to itself',
    links: [
      { type: 'derived-from', to: 'ko_' + '1'.repeat(32) },
      { type: 'cites', to: target.id },
    ],
  }).object;
  assert.ok(linker.id);
  // self-link: written via the WI3 link write path, honest unresolved envelope
  const selfObj = store.put({
    type: 'requirement',
    title: 'self-linker',
    status: 'draft',
    provenance: PROV,
    body: 'links to itself',
  }).object;
  store.addLink(selfObj.id, { type: 'cites', to: selfObj.id });

  const noFp = checkDrift(store, { capturedAt: T0 });
  const brokenKinds = noFp.findings.filter((f) => f.kind === 'broken-link');
  assert.equal(brokenKinds.length, 2); // missing-target link + self-link
  const findings = store
    .list({ type: 'analysis-finding' })
    .filter((f) => f.body.includes('broken-link'));
  assert.equal(findings.length, 2);
  const reasons = findings.map((f) => JSON.parse(f.body).reason).sort();
  assert.deepEqual(reasons, ['self-link', 'target-no-longer-exists']);
  assert.equal(noFp.actionable.length, 2);
});

void test('findings dedup on re-run over an unchanged store (identical ids)', (t) => {
  const { store } = fixture(t);
  store.put({
    type: 'requirement',
    title: 'dedup-anchor',
    status: 'draft',
    provenance: PROV,
    body: 'anchor without fingerprint',
    anchors: [{ kind: 'code-symbol', ref: 'nop-code:Demo.Dedup', confidence: 'heuristic' }],
  });
  const first = checkDrift(store, { currentFingerprint: 'fp-1', capturedAt: T0 });
  const second = checkDrift(store, { currentFingerprint: 'fp-1', capturedAt: T0 });
  assert.equal(first.minted, 1);
  assert.equal(second.minted, 0);
  assert.equal(second.deduped, first.findings.length);
  assert.deepEqual(second.findings.map((f) => f.id).sort(), first.findings.map((f) => f.id).sort());
  assert.equal(store.list({ type: 'analysis-finding' }).length, 1);
  // a fingerprint comparison against an anchor without one never produces a stale
  // finding — the absent finding keeps deduping regardless of the supplied fingerprint
  const third = checkDrift(store, { currentFingerprint: 'fp-2', capturedAt: T0 });
  assert.equal(third.byKind['absent-fingerprint'], 1);
  assert.equal(third.byKind['stale-anchor'], 0);
  assert.equal(third.minted, 0);
  // while an anchor WITH a fingerprint mints a fresh stale finding when the expected
  // value changes (observed-vs-expected is part of the finding content)
  store.put({
    type: 'requirement',
    title: 'stale-on-change',
    status: 'draft',
    provenance: PROV,
    body: 'anchor with fingerprint',
    anchors: [
      {
        kind: 'code-symbol',
        ref: 'nop-code:Demo.Change',
        graphFingerprint: 'fp-a',
        confidence: 'exact',
      },
    ],
  });
  const fourth = checkDrift(store, { currentFingerprint: 'fp-a', capturedAt: T0 });
  assert.equal(fourth.byKind['stale-anchor'], 0);
  const fifth = checkDrift(store, { currentFingerprint: 'fp-b', capturedAt: T0 });
  assert.equal(fifth.byKind['stale-anchor'], 1);
  assert.equal(fifth.minted, 1);
  const sixth = checkDrift(store, { currentFingerprint: 'fp-b', capturedAt: T0 });
  assert.equal(sixth.minted, 0);
  assert.equal(sixth.deduped, 2);
});

void test('clean store yields zero findings and no actionable ones', (t) => {
  const { store } = fixture(t);
  const target = store.put({
    type: 'requirement',
    title: 'clean-target',
    status: 'draft',
    provenance: PROV,
    body: 'target',
  }).object;
  store.put({
    type: 'requirement',
    title: 'clean-source',
    status: 'draft',
    provenance: PROV,
    body: 'resolved link, matching fingerprint',
    anchors: [
      {
        kind: 'code-symbol',
        ref: 'nop-code:Demo.Clean',
        graphFingerprint: 'fp-1',
        confidence: 'exact',
      },
    ],
    links: [{ type: 'cites', to: target.id }],
  });
  const env = checkDrift(store, { currentFingerprint: 'fp-1', capturedAt: T0 });
  assert.equal(env.findings.length, 0);
  assert.equal(env.actionable.length, 0);
  assert.equal(env.minted, 0);
});

void test('CLI transition: success exits 0 with JSON, illegal transition exits nonzero', async (t) => {
  const { store, dbPath, blobRoot } = fixture(t);
  const obj = store.put({
    type: 'requirement',
    title: 'cli-target',
    status: 'draft',
    provenance: PROV,
    body: 'body',
  }).object;
  const ok = await runCli([
    'transition',
    '--id',
    obj.id,
    '--to',
    'accepted',
    '--reason',
    'reviewed',
    '--db',
    dbPath,
    '--blob-root',
    blobRoot,
  ]);
  assert.equal(ok.code, 0);
  const out = JSON.parse(ok.stdout);
  assert.equal(out.status, 'accepted');
  assert.equal(out.recordCreated, true);
  assert.match(out.recordId, /^ko_/);
  assert.equal(store.get(obj.id)!.status, 'accepted');

  const bad = await runCli([
    'transition',
    '--id',
    obj.id,
    '--to',
    'draft',
    '--reason',
    'illegal',
    '--db',
    dbPath,
    '--blob-root',
    blobRoot,
  ]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /not an allowed transition/);
  assert.equal(store.get(obj.id)!.status, 'accepted');

  const noReason = await runCli([
    'transition',
    '--id',
    obj.id,
    '--to',
    'deprecated',
    '--db',
    dbPath,
    '--blob-root',
    blobRoot,
  ]);
  assert.equal(noReason.code, 1);
  assert.match(noReason.stderr, /missing required --reason/);
});

void test('CLI check-drift: exit 0 clean / degraded-only, exit 1 on actionable findings', async (t) => {
  const { store, dbPath, blobRoot } = fixture(t);
  const target = store.put({
    type: 'requirement',
    title: 'cli-clean-target',
    status: 'draft',
    provenance: PROV,
    body: 'target',
  }).object;
  store.put({
    type: 'requirement',
    title: 'cli-clean-source',
    status: 'draft',
    provenance: PROV,
    body: 'clean',
    anchors: [
      {
        kind: 'code-symbol',
        ref: 'nop-code:Demo.Cli',
        graphFingerprint: 'fp-1',
        confidence: 'exact',
      },
    ],
    links: [{ type: 'cites', to: target.id }],
  });
  const clean = await runCli([
    'check-drift',
    '--fingerprint',
    'fp-1',
    '--db',
    dbPath,
    '--blob-root',
    blobRoot,
  ]);
  assert.equal(clean.code, 0);
  assert.equal(JSON.parse(clean.stdout).actionable.length, 0);

  // degraded mode only (no fingerprint supplied; anchor lacks one) still exits 0
  const degradedDb = path.join(path.dirname(dbPath), 'degraded.sqlite');
  const degStore = new KnowledgeObjectStore(
    degradedDb,
    path.join(path.dirname(dbPath), 'degraded-blobs'),
  );
  t.after(() => {
    degStore.close();
  });
  degStore.put({
    type: 'requirement',
    title: 'cli-degraded',
    status: 'draft',
    provenance: PROV,
    body: 'anchor without fingerprint',
    anchors: [{ kind: 'code-symbol', ref: 'nop-code:Demo.Absent', confidence: 'heuristic' }],
  });
  const degraded = await runCli([
    'check-drift',
    '--db',
    degradedDb,
    '--blob-root',
    path.join(path.dirname(dbPath), 'degraded-blobs'),
  ]);
  assert.equal(degraded.code, 0);
  const degEnv = JSON.parse(degraded.stdout);
  assert.equal(degEnv.byKind['absent-fingerprint'], 1);
  assert.equal(degEnv.exitCode, 0);

  // actionable finding (broken link) exits 1
  const dirtyDb = path.join(path.dirname(dbPath), 'dirty.sqlite');
  const dirtyStore = new KnowledgeObjectStore(
    dirtyDb,
    path.join(path.dirname(dbPath), 'dirty-blobs'),
  );
  t.after(() => {
    dirtyStore.close();
  });
  dirtyStore.put({
    type: 'requirement',
    title: 'cli-dirty',
    status: 'draft',
    provenance: PROV,
    body: 'broken link',
    links: [{ type: 'derived-from', to: 'ko_' + '2'.repeat(32) }],
  });
  const dirty = await runCli([
    'check-drift',
    '--db',
    dirtyDb,
    '--blob-root',
    path.join(path.dirname(dbPath), 'dirty-blobs'),
  ]);
  assert.equal(dirty.code, 1);
  const dirtyEnv = JSON.parse(dirty.stdout);
  assert.equal(dirtyEnv.exitCode, 1);
  assert.equal(dirtyEnv.byKind['broken-link'], 1);
});

void test('CLI --help exits 0 and unknown command exits nonzero', async () => {
  const help = await runCli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage:/);
  const unknown = await runCli(['no-such-command']);
  assert.notEqual(unknown.code, 0);
});
