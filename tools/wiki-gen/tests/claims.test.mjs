// tests/claims.test.mjs — claims verification, sparse rulings, ordered rework.

import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CLAIM_FINDING_CODES,
  formatClaimReport,
  verifyClaims,
} from '../lib/claims.mjs';

const evidenceRoot = fileURLToPath(new URL('./fixtures/evidence', import.meta.url));
const corpusRoot = path.join(evidenceRoot, 'corpus');
const repoRoot = path.join(evidenceRoot, 'repo');
const targetWiki = path.join(corpusRoot, 'wiki', 'target-a');
const cleanWiki = path.join(corpusRoot, 'wiki', 'clean');

function outcomeByKey(result) {
  return Object.fromEntries(result.results.map((claim) => [claim.claimKey, claim]));
}

test('verifyClaims verifies each relocation state on the synthetic fixture', async () => {
  const result = await verifyClaims({ wikiDir: targetWiki, corpusRoot, repoRoot });
  const byKey = outcomeByKey(result);
  assert.equal(result.exitCode, 2);
  assert.equal(byKey['claim-intact'].evidence[0].relocation, 'intact');
  assert.equal(byKey['claim-intact'].evidence[0].verified, true);
  assert.equal(byKey['claim-unverified'].evidence[0].relocation, 'unverified');
  assert.equal(byKey['claim-unverified'].evidence[0].verified, false);
  assert.equal(byKey['claim-moved'].evidence[0].relocation, 'moved');
  assert.equal(byKey['claim-moved'].evidence[0].relocated.page, 1);
  assert.equal(byKey['claim-changed'].outcome, 'stale-unruled');
  assert.equal(byKey['claim-ruled'].outcome, 'ruled-accepted');
  assert.equal(byKey['claim-ruled'].ruling.status, 'accepted');
  assert.equal(byKey['claim-summary'].needsRuling, true);
  assert.equal(byKey['../escape'].outcome, 'stale-unruled');
  assert.equal(byKey['claim-repo'].evidence[0].relocation, 'intact');
  assert.equal(byKey['claim-repo-bad'].evidence[0].relocation, 'changed');
  assert.ok(result.findings.some((f) => f.code === CLAIM_FINDING_CODES.summary));
  assert.ok(result.findings.some((f) => f.code === CLAIM_FINDING_CODES.unsafeKey));
  assert.ok(result.findings.some((f) => f.code === CLAIM_FINDING_CODES.unruled));
  assert.ok(result.findings.some((f) => f.code === 'EV-REPO-DEGRADE' && f.key === 'src/config.ts'));
  assert.equal(byKey['claim-repo-bad'].evidence[0].degraded, 'src/config.ts#L2-L99');
});

test('rework queue is ordered by page then stable claim key and is deterministic', async () => {
  const first = await verifyClaims({ wikiDir: targetWiki, corpusRoot, repoRoot });
  const second = await verifyClaims({ wikiDir: targetWiki, corpusRoot, repoRoot });
  assert.deepEqual(first, second);
  const keys = first.reworkQueue.map((item) => `${item.page}|${item.claimKey}`);
  assert.deepEqual(keys, [...keys].sort());
  assert.ok(first.reworkQueue.every((item) => item.outcome !== 'verified'));
  assert.match(formatClaimReport(first), /rework-queue: \[/);
});

test('a clean wiki needs no ruling and exits 0', async () => {
  const result = await verifyClaims({ wikiDir: cleanWiki, corpusRoot, repoRoot });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.reworkQueue, []);
  assert.ok(result.results.every((claim) => claim.outcome === 'verified'));
});

test('sparse rulings: accepted/rejected settle stale claims; invalid status does not', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wg-claims-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(targetWiki, dir, { recursive: true });
  await mkdir(path.join(dir, 'decisions'), { recursive: true });
  await writeFile(path.join(dir, 'decisions', 'claim-ruling-claim-changed.yaml'), 'status: rejected\n', 'utf8');
  await writeFile(path.join(dir, 'decisions', 'claim-ruling-claim-repo-bad.yaml'), 'status: maybe\n', 'utf8');

  const result = await verifyClaims({ wikiDir: dir, corpusRoot, repoRoot });
  const byKey = outcomeByKey(result);
  assert.equal(byKey['claim-changed'].outcome, 'ruled-rejected');
  assert.equal(byKey['claim-changed'].ruling.status, 'rejected');
  assert.equal(byKey['claim-ruled'].outcome, 'ruled-accepted');
  assert.equal(byKey['claim-repo-bad'].outcome, 'stale-unruled');
  assert.equal(byKey['claim-repo-bad'].ruling, null);
  assert.ok(result.findings.some((f) => f.code === CLAIM_FINDING_CODES.invalidRuling && f.key === 'claim-repo-bad'));
  // The unsafe key can never be paired with a ruling file.
  assert.equal(byKey['../escape'].outcome, 'stale-unruled');
  assert.ok(result.findings.some((f) => f.code === CLAIM_FINDING_CODES.unsafeKey));
  assert.equal(result.exitCode, 2);
});

test('unsafe claim keys are refused without path escape', async () => {
  const result = await verifyClaims({ wikiDir: targetWiki, corpusRoot, repoRoot });
  const unsafe = outcomeByKey(result)['../escape'];
  assert.equal(unsafe.needsRuling, true);
  assert.equal(unsafe.ruling, null);
  const finding = result.findings.find((f) => f.code === CLAIM_FINDING_CODES.unsafeKey);
  assert.match(finding.message, /unsafe claim key refused/);
  assert.equal(finding.key, '../escape');
});
