// tests/repo-evidence.test.mjs — repo:// adapter: parsing, confinement,
// line-range validation, permalink and degradation.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  degrade,
  parseRepoEvidenceUri,
  permalink,
  REPO_DEGRADE_CODE,
  resolveRepoEvidence,
} from '../lib/repo-evidence.mjs';

const repoRoot = fileURLToPath(new URL('./fixtures/evidence/repo', import.meta.url));
const uri = 'repo://github.com/acme/kms@abc1234/src/config.ts#L2-L3';

test('parseRepoEvidenceUri accepts pinned single-line and ranged anchors', () => {
  assert.deepEqual(parseRepoEvidenceUri(uri), {
    repo: 'github.com/acme/kms', commit: 'abc1234', path: 'src/config.ts', start: 2, end: 3,
  });
  assert.deepEqual(parseRepoEvidenceUri('repo://kms@deadbeef/src/a.ts#L7'), {
    repo: 'kms', commit: 'deadbeef', path: 'src/a.ts', start: 7, end: 7,
  });
  assert.deepEqual(parseRepoEvidenceUri('repo://kms@abc1234/src/a%20b.ts#L1-L2').path, 'src/a b.ts');
});

test('parseRepoEvidenceUri rejects missing commit, traversal and non-numeric ranges', () => {
  const bad = [
    '',
    'repo://kms/src/a.ts#L2-L3',
    'repo://kms@/src/a.ts#L2-L3',
    'repo://kms@main/src/a.ts#L2-L3',
    'repo://kms@abc1234/src/../secret.ts#L2-L3',
    'repo://kms@abc1234/%2e%2e/secret.ts#L2-L3',
    'repo://kms@abc1234/%252e%252e/secret.ts#L2-L3',
    'repo://kms@abc1234//abs/a.ts#L2-L3',
    'repo://kms@abc1234/src/a.ts#Lx-Ly',
    'repo://kms@abc1234/src/a.ts#L5-L2',
    'repo://kms@abc1234/src/a.ts#L0-L2',
  ];
  for (const value of bad) assert.throws(() => parseRepoEvidenceUri(value), /invalid repo evidence URI/, value);
});

test('resolveRepoEvidence reads the pinned file and validates the exact line range', () => {
  const resolved = resolveRepoEvidence(uri, repoRoot);
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.relocation, 'intact');
  assert.equal(resolved.text, '  retries: 3,\n  timeoutMs: 1500,');
  // Same counting rule as the gate: split(/\r?\n/) includes the trailing empty entry.
  assert.equal(resolved.lineCount, 5);

  const tooFar = resolveRepoEvidence('repo://kms@abc1234/src/config.ts#L2-L99', repoRoot);
  assert.equal(tooFar.status, 'unresolved');
  assert.equal(tooFar.relocation, 'changed');
  assert.match(tooFar.reason, /out of bounds/);

  const missing = resolveRepoEvidence('repo://kms@abc1234/src/ghost.ts#L2-L3', repoRoot);
  assert.equal(missing.status, 'unresolved');
  assert.equal(missing.relocation, 'missing');
});

test('resolveRepoEvidence refuses to escape the supplied repository root', () => {
  const escaped = resolveRepoEvidence('repo://kms@abc1234/../secret.ts#L1-L2', repoRoot);
  assert.equal(escaped.status, 'unresolved');
  assert.match(escaped.reason, /invalid repo evidence URI/);
});

test('permalink is stable and degrade yields a repo-relative link plus a finding', () => {
  assert.equal(permalink(uri), 'https://github.com/acme/kms/blob/abc1234/src/config.ts#L2-L3');
  const downgraded = degrade(uri, 'remote link unavailable');
  assert.equal(downgraded.link, 'src/config.ts#L2-L3');
  assert.equal(downgraded.finding.code, REPO_DEGRADE_CODE);
  assert.equal(downgraded.finding.severity, 'warning');
  assert.match(downgraded.finding.message, /degraded .* to repository-relative link/);
});
