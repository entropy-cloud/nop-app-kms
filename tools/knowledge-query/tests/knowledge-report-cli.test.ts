// tests/knowledge-report-cli.test.ts — M3-WI8 Phase 2: the knowledge-report ingest CLI
// end-to-end (multi-file inputs, per-channel envelope, idempotent re-run, skips, exit
// codes, --domain/--repo-root/--captured-at semantics).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openKnowledgeStore } from '../src/knowledge-store.ts';
import { main } from '../src/ingest-knowledge-report.ts';

const CLI = fileURLToPath(new URL('../src/ingest-knowledge-report.ts', import.meta.url));

const CHECK = {
  id: 'P1',
  subject: 'state-machines/demo.fsm.xml',
  verdict: 'FAIL',
  message: 'terminal unreachable',
  epistemic: 'proved',
  approx: 'exact',
  polarity: 'reach',
  assumptions: [],
};

const FACT = {
  id: 'fact-0000000000000001',
  kind: 'coverage',
  subject: 'state-machines/demo.fsm.xml',
  epistemic: 'measured',
  value: 6,
  provenance: 'fsm-check P1 census',
  derivedFrom: ['P1'],
  state: 'present',
};

const FACT2 = {
  ...FACT,
  id: 'fact-0000000000000002',
  kind: 'runtime-unmapped-group',
  subject: 'ErpCsQualityDashboard',
  value: { pages: 1 },
  provenance: 'correlation-facts:runtime-model',
  derivedFrom: ['artifact:model', 'artifact:runtime'],
};

const SIGNAL = {
  id: 'signal-0000000000000001',
  kind: 'risk-rank',
  subject: 'state-machines/demo.fsm.xml',
  epistemic: 'heuristic',
  score: 0.8,
  confidence: 0.6,
  reason: 'P1 ranks above average risk',
  provenance: 'fsm-check P1',
  suggests: ['review:P1'],
};

const JUDGMENT = {
  id: 'judgment-0000000000000001',
  question: 'Is the P1 failure a real defect?',
  verdict: 'accept',
  epistemic: 'judged',
  actor: 'human:maintainer',
  rationale: 'the witness replays',
  inputs: ['fact-0000000000000001'],
  observedAt: '2026-12-21T04:02:00Z',
};

interface Channels {
  checks?: unknown[];
  facts?: unknown[];
  signals?: unknown[];
  judgments?: unknown[];
}

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'wi8-cli-'));
}

function reportDoc(channels: Channels, domain = 'demo'): Record<string, unknown> {
  return {
    schema: 'knowledge-report-v1',
    domain,
    checks: [],
    facts: [],
    signals: [],
    judgments: [],
    ...channels,
    summary: {
      checks: { applicable: 0, pass: 0, fail: 0, notApplicable: 0, vacuous: 0 },
      facts: 0,
      signals: 0,
      judgments: 0,
    },
  };
}

function writeReport(dir: string, name: string, channels: Channels, domain = 'demo'): string {
  const file = path.join(dir, name);
  writeFileSync(file, `${JSON.stringify(reportDoc(channels, domain))}\n`);
  return file;
}

function dbArgs(dir: string): string[] {
  return ['--db', path.join(dir, 'ko.sqlite'), '--blob-root', path.join(dir, 'blobs')];
}

/** In-process run: captures the stdout envelope and asserts a clean exit. */
function runCli(args: string[]): any {
  const logs: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: any) => {
    logs.push(String(chunk));
    return true;
  }) as any;
  try {
    assert.equal(main(args), 0);
  } finally {
    process.stdout.write = orig;
  }
  return JSON.parse(logs.join(''));
}

/** Real process run: for exit codes and the stderr prefix contract. */
function runProcess(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

void test('mixed report: 1 check + 2 facts + 1 signal + 1 judgment → minted 5; re-run → deduped 5', () => {
  const dir = tempDir();
  const file = writeReport(dir, 'mixed.json', {
    checks: [CHECK],
    facts: [FACT, FACT2],
    signals: [SIGNAL],
    judgments: [JUDGMENT],
  });
  const first = runCli(['--report', file, ...dbArgs(dir), '--captured-at', '2026-12-21T00:00:00Z']);
  assert.equal(first.schema, 'knowledge-ingest-v1');
  assert.equal(first.totals.minted, 5);
  assert.equal(first.totals.deduped, 0);
  assert.equal(first.totals.accepted, 5);
  assert.deepEqual(first.channels.checks, { accepted: 1, minted: 1, deduped: 0, skipped: 0 });
  assert.deepEqual(first.channels.facts, { accepted: 2, minted: 2, deduped: 0, skipped: 0 });
  assert.deepEqual(first.channels.signals, { accepted: 1, minted: 1, deduped: 0, skipped: 0 });
  assert.deepEqual(first.channels.judgments, { accepted: 1, minted: 1, deduped: 0, skipped: 0 });
  assert.equal(first.inputs.length, 1);
  assert.equal(first.inputs[0].domain, 'demo');
  assert.equal(first.inputs[0].accepted, 5);
  assert.equal(first.inputs[0].skipped, 0);
  assert.deepEqual(first.inputs[0].channels.facts, { accepted: 2, skipped: 0 });
  assert.deepEqual(first.skipped, []);

  const second = runCli([
    '--report',
    file,
    ...dbArgs(dir),
    '--captured-at',
    '2026-12-21T09:00:00Z',
  ]);
  assert.equal(second.totals.minted, 0);
  assert.equal(second.totals.deduped, 5);
});

void test('multiple inputs: comma-separated --report and positional files each ingest separately', () => {
  const dir = tempDir();
  const a = writeReport(dir, 'a.json', { facts: [FACT] }, 'domain-a');
  const b = writeReport(dir, 'b.json', { signals: [SIGNAL] }, 'domain-b');

  const comma = runCli(['--report', `${a},${b}`, ...dbArgs(dir)]);
  assert.equal(comma.inputs.length, 2);
  assert.deepEqual(
    comma.inputs.map((i: any) => [i.file, i.domain, i.accepted]),
    [
      [a, 'domain-a', 1],
      [b, 'domain-b', 1],
    ],
  );
  assert.equal(comma.totals.minted, 2);

  const positional = runCli([a, b, ...dbArgs(dir)]);
  assert.equal(positional.inputs.length, 2);
  assert.equal(positional.totals.minted, 0);
  assert.equal(positional.totals.deduped, 2);
});

void test('duplicate entries inside one report: first mints, second dedupes', () => {
  const dir = tempDir();
  const file = writeReport(dir, 'dup.json', { facts: [FACT, FACT] });
  const env = runCli(['--report', file, ...dbArgs(dir)]);
  assert.equal(env.totals.accepted, 2);
  assert.equal(env.totals.minted, 1);
  assert.equal(env.totals.deduped, 1);
});

void test('invalid entry is skipped with a stable reason; the rest of the report still ingests', () => {
  const dir = tempDir();
  const file = writeReport(dir, 'bad-entry.json', {
    facts: [{ ...FACT, epistemic: 'heuristic' }, FACT2],
  });
  const env = runCli(['--report', file, ...dbArgs(dir)]);
  assert.equal(env.totals.accepted, 1);
  assert.equal(env.totals.minted, 1);
  assert.equal(env.totals.skipped, 1);
  assert.equal(env.channels.facts.skipped, 1);
  assert.equal(env.inputs[0].skipped, 1);
  assert.deepEqual(env.inputs[0].channels.facts, { accepted: 1, skipped: 1 });
  assert.equal(env.skipped.length, 1);
  assert.equal(env.skipped[0].file, file);
  assert.equal(env.skipped[0].channel, 'facts');
  assert.equal(env.skipped[0].id, FACT.id);
  assert.match(env.skipped[0].reason, /does not match channel 'facts'/);
});

void test('report-level failure exits 1 with the stderr prefix and writes nothing', () => {
  const dir = tempDir();
  const file = path.join(dir, 'not-v1.json');
  writeFileSync(file, `${JSON.stringify({ schema: 'check-report-v1', models: [] })}\n`);
  const db = path.join(dir, 'ko.sqlite');
  const r = runProcess(['--report', file, '--db', db, '--blob-root', path.join(dir, 'blobs')]);
  assert.equal(r.status, 1);
  assert.match(
    r.stderr,
    /\[ingest-knowledge-report\] .*not-v1\.json: schema must be 'knowledge-report-v1'/,
  );
  assert.equal(existsSync(db), false, 'no store is opened on report-level failure');
  assert.equal(existsSync(path.join(dir, 'blobs')), false);

  const missing = runProcess(['--report', path.join(dir, 'nope.json'), '--db', db]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /\[ingest-knowledge-report\] .*nope\.json: file not found/);
});

void test('--help exits 0 and prints usage', () => {
  const r = runProcess(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage: node src\/ingest-knowledge-report\.ts/);
  assert.match(r.stdout, /--captured-at/);
});

void test('empty report is an honest pass: exit 0, zero totals', () => {
  const dir = tempDir();
  const file = writeReport(dir, 'empty.json', {});
  const env = runCli(['--report', file, ...dbArgs(dir)]);
  assert.deepEqual(env.totals, { accepted: 0, minted: 0, deduped: 0, skipped: 0 });
  assert.equal(env.inputs[0].accepted, 0);
  assert.deepEqual(env.skipped, []);
});

void test('--domain overrides the report domain and changes sourcePath (and thus object id)', () => {
  const dir = tempDir();
  const file = writeReport(dir, 'dom.json', { facts: [FACT] }, 'report-domain');
  const args = dbArgs(dir);
  runCli(['--report', file, ...args]);
  const overridden = runCli(['--report', file, '--domain', 'flag-domain', ...args]);
  assert.equal(overridden.inputs[0].domain, 'flag-domain');
  assert.equal(overridden.totals.minted, 1); // different sourcePath → different object id
  const store = openKnowledgeStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
  const sourcePaths = store
    .list({ type: 'derived-knowledge' })
    .map((o) => o.provenance.sourcePath)
    .sort();
  assert.deepEqual(sourcePaths, ['knowledge-report:flag-domain', 'knowledge-report:report-domain']);
  store.close();
});

void test('--repo-root decides the default db location; --captured-at enters provenance only', () => {
  const dir = tempDir();
  const file = writeReport(dir, 'root.json', { facts: [FACT] });
  const repoRoot = path.join(dir, 'repo');
  const env = runCli([
    '--report',
    file,
    '--repo-root',
    repoRoot,
    '--captured-at',
    '2026-12-21T00:00:00Z',
  ]);
  assert.equal(env.totals.minted, 1);
  const dbPath = path.join(
    repoRoot,
    'tools',
    'knowledge-query',
    'index-data',
    'knowledge-objects.sqlite',
  );
  assert.equal(existsSync(dbPath), true);

  // same report, different capturedAt → same object id (deduped), provenance keeps the first
  const again = runCli([
    '--report',
    file,
    '--repo-root',
    repoRoot,
    '--captured-at',
    '2026-12-22T12:00:00Z',
  ]);
  assert.equal(again.totals.minted, 0);
  assert.equal(again.totals.deduped, 1);
  const store = openKnowledgeStore(dbPath, path.join(path.dirname(dbPath), 'blobs'));
  const [object] = store.list({ type: 'derived-knowledge' });
  assert.equal(object.provenance.capturedAt, '2026-12-21T00:00:00Z');
  assert.equal(object.provenance.producer, 'kms:knowledge-report-ingest');
  store.close();
});

// T5 (requirements-traceability design §6.1): CLI-level proof — an unresolved exact
// reference token never fails the ingest, and the deduped re-ingest path re-runs token
// resolution so a late-arriving requirement clears the stale unresolvedRefs row and
// gains the now-resolvable link.
void test('T5: unresolved token exits 0; re-ingest after the target lands clears it and attaches the link', () => {
  const dir = tempDir();
  const fact = {
    ...FACT,
    id: 'fact-t5-late',
    derivedFrom: ['requirement:acme:late'],
  };
  const file = writeReport(dir, 't5.json', { facts: [fact] });
  const dbPath = path.join(dir, 'ko.sqlite');

  // first ingest: the requirement does not exist yet — exit 0, unresolvedRefs row only
  const first = runCli(['--report', file, ...dbArgs(dir)]);
  assert.equal(first.totals.minted, 1);
  const store = openKnowledgeStore(dbPath, path.join(dir, 'blobs'));
  const [object] = store.list({ type: 'derived-knowledge' });
  assert.deepEqual(object.links, []);
  assert.deepEqual(object.unresolvedLinks, []);
  assert.deepEqual(store.getUnresolvedRefs(object.id), [
    { field: 'derivedFrom', token: 'requirement:acme:late', reason: 'not-found' },
  ]);

  // the requirement object arrives late
  const requirementId = store
    .put({
      type: 'requirement',
      title: 'requirement acme:late',
      status: 'accepted',
      provenance: {
        sourcePath: 'docs/requirements/late.md',
        contentHash: 'hash-t5-late',
        capturedAt: '2026-12-25T00:00:00Z',
        producer: 't5-cli-test',
      },
      body: 'requirement body',
      logicalKey: 'acme:late',
    })
    .object.id;
  store.close();

  // re-ingest the SAME report: the entry dedupes (created=false) but the T5 derivation
  // re-runs on the deduped path — stale row cleared, link attached, nothing doubled
  const second = runCli(['--report', file, ...dbArgs(dir)]);
  assert.equal(second.totals.minted, 0);
  assert.equal(second.totals.deduped, 1);
  const store2 = openKnowledgeStore(dbPath, path.join(dir, 'blobs'));
  const [again] = store2.list({ type: 'derived-knowledge' });
  assert.equal(again.id, object.id, 'content identity is unchanged');
  assert.deepEqual(again.links, [{ type: 'derived-from', to: requirementId, resolved: true }]);
  assert.deepEqual(again.unresolvedLinks, []);
  assert.deepEqual(store2.getUnresolvedRefs(again.id), []);
  store2.close();
});
