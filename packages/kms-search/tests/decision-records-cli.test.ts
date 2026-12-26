// tests/decision-records-cli.test.ts — M3-WI10 Phase 2: the record-decision CLI
// (record / review / transition envelopes, exit codes, stderr prefix, creation-only
// status, successor passthrough). Consumed inputs are real WI8-shaped objects.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openKnowledgeStore, type KnowledgeStore } from '../src/knowledge-store.ts';
import { knowledgeEntryInput } from '../src/knowledge-report.ts';
import { main } from '../src/record-decision.ts';

const CLI = fileURLToPath(new URL('../src/record-decision.ts', import.meta.url));
const CAPTURED_AT = '2026-12-21T00:00:00.000Z';

const CHECK = {
  id: 'C1',
  subject: 'svc/order',
  scope: 'module-order',
  verdict: 'FAIL',
  message: 'terminal unreachable',
  epistemic: 'proved',
  approx: 'exact',
  polarity: 'reach',
  assumptions: [],
};
const FACT = {
  id: 'F1',
  kind: 'coverage',
  subject: 'svc/order',
  scope: 'module-order',
  epistemic: 'measured',
  value: 6,
  provenance: 'fsm-check P1 census',
  derivedFrom: ['C1'],
};

interface Workspace {
  root: string;
  db: string;
  blobs: string;
}

function workspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), 'wi10-cli-'));
  return { root, db: path.join(root, 'ko.sqlite'), blobs: path.join(root, 'blobs') };
}

function dbArgs(ws: Workspace): string[] {
  return ['--db', ws.db, '--blob-root', ws.blobs];
}

/** Two real derived-knowledge objects (one measured fact, one proved check). */
function seedKnowledge(ws: Workspace): { factId: string; checkId: string } {
  const store = openKnowledgeStore(ws.db, ws.blobs);
  try {
    const fact = store.put(
      knowledgeEntryInput(FACT, 'facts', { capturedAt: CAPTURED_AT, domain: 'wi10-cli' }),
    ).object;
    const check = store.put(
      knowledgeEntryInput(CHECK, 'checks', { capturedAt: CAPTURED_AT, domain: 'wi10-cli' }),
    ).object;
    return { factId: fact.id, checkId: check.id };
  } finally {
    store.close();
  }
}

function recordArgs(over: Record<string, string> = {}): string[] {
  const values: Record<string, string> = {
    question: 'Accept the C1 failure?',
    verdict: 'accept',
    actor: 'ai:maintainer',
    rationale: 'the witness replays',
    'observed-at': '2026-12-21T11:00:00Z',
    ...over,
  };
  return Object.entries(values).flatMap(([key, value]) => [`--${key}`, value]);
}

/** In-process run: captures the stdout envelope and asserts a clean exit. */
function runCli(args: string[]): any {
  const logs: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => logs.push(a.join(' '));
  try {
    assert.equal(main(args), 0);
  } finally {
    console.log = orig;
  }
  return JSON.parse(logs.join('\n'));
}

/** Real process run: for exit codes and the stderr prefix contract. */
function runProcess(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function readObject(ws: Workspace, id: string) {
  const store: KnowledgeStore = openKnowledgeStore(ws.db, ws.blobs);
  try {
    return store.get(id);
  } finally {
    store.close();
  }
}

void test('record: stable envelope, consumed class snapshot, re-run dedupes', () => {
  const ws = workspace();
  try {
    const { factId, checkId } = seedKnowledge(ws);
    const first = runCli([...recordArgs(), '--consumed', `${checkId},${factId}`, ...dbArgs(ws)]);
    assert.deepEqual(Object.keys(first), ['schema', 'action', 'objectId', 'created']);
    assert.equal(first.schema, 'decision-record-v1');
    assert.equal(first.action, 'record');
    assert.match(first.objectId, /^ko_[0-9a-f]{32}$/);
    assert.equal(first.created, true);

    const second = runCli([...recordArgs(), '--consumed', `${factId},${checkId}`, ...dbArgs(ws)]);
    assert.equal(second.created, false);
    assert.equal(second.objectId, first.objectId);

    const stored = readObject(ws, first.objectId);
    assert.ok(stored);
    assert.equal(stored.status, 'draft');
    const inputs = stored.body
      .split('\n')
      .find((line) => line.startsWith('inputs: '))
      ?.slice('inputs: '.length);
    const parsed = JSON.parse(inputs ?? '[]') as Array<Record<string, unknown>>;
    assert.deepEqual(
      parsed.map((i) => [i.id, i.epistemic, i.channel, i.resolved]),
      [
        [factId, 'measured', 'facts', true],
        [checkId, 'proved', 'checks', true],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
  } finally {
    rmWorkspace(ws);
  }
});

void test('review lists the snapshot; transition keeps the body and appends a governance record', () => {
  const ws = workspace();
  try {
    const { factId, checkId } = seedKnowledge(ws);
    const rec = runCli([...recordArgs(), '--consumed', `${factId},${checkId}`, ...dbArgs(ws)]);

    const review = runCli(['--review', ...dbArgs(ws)]);
    assert.deepEqual(Object.keys(review), ['schema', 'action', 'review']);
    assert.equal(review.action, 'review');
    assert.equal(review.review.total, 1);
    assert.equal(review.review.malformed, 0);
    assert.deepEqual(review.review.filters, {});
    assert.deepEqual(review.review.counts.byStatus, { draft: 1 });
    const decision = review.review.decisions[0];
    assert.equal(decision.objectId, rec.objectId);
    assert.equal(decision.actor, 'ai:maintainer');
    assert.equal(decision.verdict, 'accept');
    const byId = new Map<string, any>(decision.inputs.map((i: any) => [i.id, i]));
    assert.deepEqual(byId.get(factId), {
      id: factId,
      epistemic: 'measured',
      channel: 'facts',
      resolved: true,
    });
    assert.deepEqual(byId.get(checkId), {
      id: checkId,
      epistemic: 'proved',
      channel: 'checks',
      resolved: true,
    });

    // exact-match filters; an unknown value is the honest empty set
    assert.equal(
      runCli(['--review', '--review-actor', 'ai:maintainer', ...dbArgs(ws)]).review.total,
      1,
    );
    assert.equal(
      runCli(['--review', '--review-actor', 'human:maintainer', ...dbArgs(ws)]).review.total,
      0,
    );
    assert.equal(
      runCli(['--review', '--review-status', 'accepted', ...dbArgs(ws)]).review.total,
      0,
    );
    assert.equal(
      runCli(['--review', '--review-status', 'published', ...dbArgs(ws)]).review.total,
      0,
    );

    const bodyBefore = readObject(ws, rec.objectId)?.body;
    const tr = runCli([
      '--transition',
      rec.objectId,
      '--to',
      'accepted',
      '--actor',
      'human:maintainer',
      '--rationale',
      'rechecked',
      ...dbArgs(ws),
    ]);
    assert.deepEqual(Object.keys(tr), ['schema', 'action', 'transition']);
    assert.equal(tr.action, 'transition');
    assert.deepEqual(Object.keys(tr.transition), [
      'recordId',
      'koId',
      'from',
      'to',
      'reason',
      'capturedAt',
    ]);
    assert.equal(tr.transition.koId, rec.objectId);
    assert.equal(tr.transition.from, 'draft');
    assert.equal(tr.transition.to, 'accepted');
    assert.equal(tr.transition.reason, 'human:maintainer: rechecked');
    assert.ok(tr.transition.capturedAt);

    const accepted = runCli(['--review', '--review-status', 'accepted', ...dbArgs(ws)]);
    assert.equal(accepted.review.total, 1);
    assert.equal(accepted.review.decisions[0].objectId, rec.objectId);

    // the decision body is unchanged; the governance record carries actor/rationale
    assert.equal(readObject(ws, rec.objectId)?.body, bodyBefore);
    const governance = readObject(ws, tr.transition.recordId);
    assert.ok(governance);
    assert.equal(governance.provenance.sourcePath, `ko:${rec.objectId}`);
    assert.equal(JSON.parse(governance.body).reason, 'human:maintainer: rechecked');
    // ... and it never enters the decision-record review list
    assert.equal(runCli(['--review', ...dbArgs(ws)]).review.total, 1);
  } finally {
    rmWorkspace(ws);
  }
});

void test('illegal transitions, same status, unknown id and unknown status exit 1 with the prefix', () => {
  const ws = workspace();
  try {
    const rec = runCli([...recordArgs(), ...dbArgs(ws)]);
    const deprecated = runCli([
      '--transition',
      rec.objectId,
      '--to',
      'deprecated',
      '--actor',
      'human:h',
      '--rationale',
      'obsolete',
      ...dbArgs(ws),
    ]);
    assert.equal(deprecated.transition.to, 'deprecated');

    const back = runProcess([
      '--transition',
      rec.objectId,
      '--to',
      'accepted',
      '--actor',
      'human:h',
      '--rationale',
      'revive',
      ...dbArgs(ws),
    ]);
    assert.equal(back.status, 1);
    assert.match(
      back.stderr,
      /^\[record-decision\] transition rejected: deprecated→accepted is not an allowed transition/m,
    );

    const same = runProcess([
      '--transition',
      rec.objectId,
      '--to',
      'deprecated',
      '--actor',
      'human:h',
      '--rationale',
      'again',
      ...dbArgs(ws),
    ]);
    assert.equal(same.status, 1);
    assert.match(same.stderr, /^\[record-decision\] /m);

    const unknown = runProcess([
      '--transition',
      `ko_${'a'.repeat(32)}`,
      '--to',
      'accepted',
      '--actor',
      'human:h',
      '--rationale',
      'x',
      ...dbArgs(ws),
    ]);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /not found/);

    const badTo = runProcess([
      '--transition',
      rec.objectId,
      '--to',
      'published',
      '--actor',
      'human:h',
      '--rationale',
      'x',
      ...dbArgs(ws),
    ]);
    assert.equal(badTo.status, 1);
    assert.match(badTo.stderr, /unknown target status 'published'/);
  } finally {
    rmWorkspace(ws);
  }
});

void test('usage and parameter errors: exit 1 or 2 with the prefix; --help exits 0', () => {
  const ws = workspace();
  try {
    const missing = runProcess(['--question', 'Q', ...dbArgs(ws)]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /^\[record-decision\] missing required --verdict/m);

    const both = runProcess(['--review', '--transition', 'ko_x', ...dbArgs(ws)]);
    assert.equal(both.status, 2);
    assert.match(both.stderr, /^\[record-decision\] --review and --transition cannot be combined/m);

    // the db path is a directory: opening the store fails honestly
    const badDb = runProcess(['--review', '--db', ws.root, '--blob-root', ws.blobs]);
    assert.equal(badDb.status, 1);
    assert.match(badDb.stderr, /^\[record-decision\] /m);

    const help = runProcess(['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^Usage:/);
    assert.match(help.stdout, /node src\/record-decision\.ts/);
    assert.match(help.stdout, /--successor/);
    assert.match(help.stdout, /CREATION-ONLY/);
  } finally {
    rmWorkspace(ws);
  }
});

void test('--initial-status is creation-only: a re-record keeps the first status', () => {
  const ws = workspace();
  try {
    const first = runCli([...recordArgs(), '--initial-status', 'accepted', ...dbArgs(ws)]);
    assert.equal(first.created, true);
    assert.equal(readObject(ws, first.objectId)?.status, 'accepted');

    const second = runCli([...recordArgs(), '--initial-status', 'draft', ...dbArgs(ws)]);
    assert.equal(second.created, false);
    assert.equal(second.objectId, first.objectId);
    assert.equal(readObject(ws, first.objectId)?.status, 'accepted');

    const invalid = runProcess([...recordArgs(), '--initial-status', 'deprecated', ...dbArgs(ws)]);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /--initial-status must be draft or accepted/);
  } finally {
    rmWorkspace(ws);
  }
});

void test('--to superseded requires --successor and writes the back-link', () => {
  const ws = workspace();
  try {
    const first = runCli([...recordArgs(), ...dbArgs(ws)]);
    const successor = runCli([
      ...recordArgs({ question: 'Successor decision', 'observed-at': '2026-12-21T11:05:00Z' }),
      ...dbArgs(ws),
    ]);
    assert.notEqual(successor.objectId, first.objectId);

    const missing = runProcess([
      '--transition',
      first.objectId,
      '--to',
      'superseded',
      '--actor',
      'human:h',
      '--rationale',
      'replaced',
      ...dbArgs(ws),
    ]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /requires a successorId/);

    const ok = runCli([
      '--transition',
      first.objectId,
      '--to',
      'superseded',
      '--successor',
      successor.objectId,
      '--actor',
      'human:h',
      '--rationale',
      'replaced',
      ...dbArgs(ws),
    ]);
    assert.equal(ok.transition.to, 'superseded');
    assert.ok(
      readObject(ws, successor.objectId)?.links.some(
        (l) => l.type === 'supersedes' && l.to === first.objectId,
      ),
    );
  } finally {
    rmWorkspace(ws);
  }
});

function rmWorkspace(ws: Workspace): void {
  rmSync(ws.root, { recursive: true, force: true });
}
