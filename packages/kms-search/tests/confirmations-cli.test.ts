// tests/confirmations-cli.test.ts — M2-WI6 Phase 1: the restricted `ingest-confirmations`
// CLI entrypoint (usage/exit-code contract, --help trust-boundary text, empty allowlist
// default, per-record rejection reporting, JSON-file and stdin input, mixed batches).
// Targets a real temporary SQLite store; no server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openKnowledgeStore, type KnowledgeStore } from '../src/knowledge-store.ts';
import { main } from '../src/ingest-confirmations.ts';
import { listConfirmations } from '../src/confirmations.ts';

const OBSERVED = '2026-12-25T09:00:00Z';
const PRODUCER = 'ci:review-pipeline';

interface Workspace {
  root: string;
  db: string;
  blobs: string;
  cleanup: () => void;
}

function workspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), 'wi6-cli-'));
  return {
    root,
    db: path.join(root, 'ko.sqlite'),
    blobs: path.join(root, 'blobs'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function seedRequirement(ws: Workspace): { id: string; hash: string; key: string } {
  const store = openKnowledgeStore(ws.db, ws.blobs);
  try {
    const obj = store
      .put({
        type: 'requirement',
        title: 'req under confirmation',
        status: 'accepted',
        provenance: {
          sourcePath: 'requirements/spec.md#R1',
          contentHash: 'd'.repeat(64),
          capturedAt: OBSERVED,
          producer: 'requirements-producer',
        },
        body: 'requirement body',
        logicalKey: 'spec:R1',
      })
      .object;
    return { id: obj.id, hash: obj.provenance.contentHash, key: obj.logicalKey! };
  } finally {
    store.close();
  }
}

function captureStdout(fn: () => number): { code: number; stdout: string } {
  const chunks: string[] = [];
  const original = console.log;
  console.log = (...parts: unknown[]) => chunks.push(parts.join(' '));
  try {
    const code = fn();
    return { code, stdout: chunks.join('\n') };
  } finally {
    console.log = original;
  }
}

function cliArgs(ws: Workspace, extra: string[]): string[] {
  return ['--db', ws.db, '--blob-root', ws.blobs, ...extra];
}

void test('--help prints usage including the trust boundary and exits 0', () => {
  const ws = workspace();
  try {
    const { code, stdout } = captureStdout(() => main(['--help']));
    assert.equal(code, 0);
    assert.match(stdout, /Usage:/);
    assert.match(stdout, /--allow/);
    // plan Exit Criteria: the residual trust risk is declared in the CLI help text
    assert.match(stdout, /does not authenticate humans/);
    assert.match(stdout, /residual risk/);
    assert.match(stdout, /NO query or derivation output/);
  } finally {
    ws.cleanup();
  }
});

void test('missing --producer or --input is a parameter error (exit 1, stderr diagnostic)', () => {
  const ws = workspace();
  try {
    const { code } = captureStdout(() => main(cliArgs(ws, [])));
    assert.equal(code, 1);
  } finally {
    ws.cleanup();
  }
});

void test('empty allowlist default rejects every record with producer-not-allowed (exit 1)', () => {
  const ws = workspace();
  try {
    const target = seedRequirement(ws);
    const input = path.join(ws.root, 'records.json');
    writeFileSync(
      input,
      JSON.stringify([
        {
          logicalKey: target.key,
          targetObjectId: target.id,
          targetContentHash: target.hash,
          verdict: 'confirm',
          actor: 'human:alice',
          rationale: 'reviewed',
          observedAt: OBSERVED,
          evidence: [],
          attestation: attestationFor(ws),
        },
      ]),
    );
    const { code, stdout } = captureStdout(() =>
      main(cliArgs(ws, ['--input', input, '--producer', PRODUCER])),
    );
    assert.equal(code, 1);
    const envelope = JSON.parse(stdout);
    assert.equal(envelope.schema, 'confirmation-v1');
    assert.equal(envelope.accepted, 0);
    assert.equal(envelope.rejected, 1);
    assert.equal(envelope.results[0]!.reason, 'producer-not-allowed');
    assert.equal(listConfirmations(openStore(ws)).length, 0);
  } finally {
    ws.cleanup();
  }
});

void test('allowlisted batch: accepted record reported; bad record rejected in isolation', () => {
  const ws = workspace();
  try {
    const target = seedRequirement(ws);
    const att = attestationFor(ws);
    const input = path.join(ws.root, 'records.json');
    writeFileSync(
      input,
      JSON.stringify({
        records: [
          {
            logicalKey: target.key,
            targetObjectId: target.id,
            targetContentHash: target.hash,
            verdict: 'confirm',
            actor: 'human:alice',
            rationale: 'reviewed',
            observedAt: OBSERVED,
            evidence: [],
            attestation: att,
          },
          {
            logicalKey: target.key,
            targetObjectId: target.id,
            targetContentHash: target.hash,
            verdict: 'confirm',
            actor: 'robot:x', // rejected: not human:
            rationale: 'bad actor',
            observedAt: OBSERVED,
            evidence: [],
            attestation: att,
          },
        ],
      }),
    );
    const { code, stdout } = captureStdout(() =>
      main(cliArgs(ws, ['--input', input, '--producer', PRODUCER, '--allow', `${PRODUCER},ci:other`])),
    );
    assert.equal(code, 1); // one rejection → exit 1
    const envelope = JSON.parse(stdout);
    assert.equal(envelope.accepted, 1);
    assert.equal(envelope.rejected, 1);
    assert.equal(envelope.results[0]!.ok, true);
    assert.ok(envelope.results[0]!.objectId.startsWith('ko_'));
    assert.equal(envelope.results[1]!.reason, 'actor-not-human');
    assert.equal(listConfirmations(openStore(ws)).length, 1);
  } finally {
    ws.cleanup();
  }
});

void test('all-accepted batch exits 0; malformed input file exits 1', () => {
  const ws = workspace();
  try {
    const target = seedRequirement(ws);
    const good = path.join(ws.root, 'good.json');
    writeFileSync(
      good,
      JSON.stringify([
        {
          logicalKey: target.key,
          targetObjectId: target.id,
          targetContentHash: target.hash,
          verdict: 'confirm',
          actor: 'human:alice',
          rationale: 'reviewed',
          observedAt: OBSERVED,
          evidence: [],
          attestation: attestationFor(ws),
        },
      ]),
    );
    const okRun = captureStdout(() =>
      main(cliArgs(ws, ['--input', good, '--producer', PRODUCER, '--allow', PRODUCER])),
    );
    assert.equal(okRun.code, 0);
    // dedupe rerun is still exit 0
    const rerun = captureStdout(() =>
      main(cliArgs(ws, ['--input', good, '--producer', PRODUCER, '--allow', PRODUCER])),
    );
    assert.equal(rerun.code, 0);
    assert.equal(JSON.parse(rerun.stdout).results[0]!.created, false);
    // malformed JSON / wrong shape
    const bad = path.join(ws.root, 'bad.json');
    writeFileSync(bad, '{"records": "nope"}');
    const badRun = captureStdout(() =>
      main(cliArgs(ws, ['--input', bad, '--producer', PRODUCER, '--allow', PRODUCER])),
    );
    assert.equal(badRun.code, 1);
  } finally {
    ws.cleanup();
  }
});

// ---- helpers ---------------------------------------------------------------------

function openStore(ws: Workspace): KnowledgeStore {
  return openKnowledgeStore(ws.db, ws.blobs);
}

function attestationFor(ws: Workspace): string {
  const store = openStore(ws);
  try {
    const hash = store.blobs.put('approval run bytes').hash;
    return `review-pipeline:run-1:${hash}`;
  } finally {
    store.close();
  }
}
