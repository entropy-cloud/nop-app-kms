// tests/evidence.test.mjs — independent PDF evidence adapter: byte contract,
// match ladder, relocation states and corpus confinement.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  matchEvidence,
  parseEvidenceUri,
  RELOCATION_STATES,
  resolveEvidenceUri,
  verifyEvidence,
} from '../lib/evidence.mjs';

const corpusRoot = fileURLToPath(new URL('./fixtures/evidence/corpus', import.meta.url));
const uri1 = 'analyzed://target-a/pdf-page-1#chars=1-42';
const quote = 'The gateway failure rate is 0.50 percent.';

async function bodyHash(page) {
  const markdown = await readFile(`${corpusRoot}/target-a/conversion/full.md`, 'utf8');
  const anchor = `<a id="pdf-page-${page}"></a>`;
  const start = markdown.indexOf(anchor) + anchor.length;
  const next = markdown.indexOf('<a id="pdf-page-', start);
  const body = next < 0 ? markdown.slice(start) : markdown.slice(start, next);
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

test('parseEvidenceUri decodes once and accepts a valid analyzed:// anchor', () => {
  assert.deepEqual(parseEvidenceUri(uri1), { target: 'target-a', page: 1, start: 1, end: 42 });
  assert.deepEqual(parseEvidenceUri('analyzed://target%2Da/pdf-page-2#chars=0-5'), {
    target: 'target-a', page: 2, start: 0, end: 5,
  });
});

test('parseEvidenceUri rejects traversal, absolute targets and malformed ranges', () => {
  const bad = [
    '',
    'target-a/pdf-page-1#chars=1-42',
    'analyzed://target-a/pdf-page-1',
    'analyzed://target-a/pdf-page-1#chars=5-2',
    'analyzed://target-a/pdf-page-1#chars=1-1',
    'analyzed://target-a/pdf-page-0#chars=1-2',
    'analyzed:///abs/pdf-page-1#chars=1-2',
    'analyzed://C:%5Cwiki/pdf-page-1#chars=1-2',
    'analyzed://../outside/pdf-page-1#chars=1-2',
    'analyzed://a/../b/pdf-page-1#chars=1-2',
    'analyzed://target-a/pdf-page-1#chars=x-y',
    'analyzed://target-a/pdf-page-1#chars=1-2#extra',
    'analyzed://target-a/pdf-page-1#chars=1-2%ZZ',
    'analyzed://%2e%2e/outside/pdf-page-1#chars=1-2',
    'analyzed://%252e%252e/outside/pdf-page-1#chars=1-2',
  ];
  for (const uri of bad) assert.throws(() => parseEvidenceUri(uri), /invalid evidence URI/, uri);
});

test('resolveEvidenceUri slices the untrimmed body and verifies an optional full hash', async () => {
  const hash = await bodyHash(1);
  const verified = resolveEvidenceUri(uri1, corpusRoot, { textHash: hash });
  assert.equal(verified.status, 'resolved');
  assert.equal(verified.text, quote);
  assert.equal(verified.verified, true);
  assert.equal(verified.textHash, hash);
  assert.match(hash, /^[0-9a-f]{64}$/);

  const unverified = resolveEvidenceUri(uri1, corpusRoot);
  assert.equal(unverified.status, 'resolved');
  assert.equal(unverified.text, quote);
  assert.equal(unverified.verified, false);
  assert.equal(unverified.textHash, hash);
});

test('resolveEvidenceUri returns explicit unresolved reasons without guessing a page', async () => {
  const hash = await bodyHash(1);
  assert.match(resolveEvidenceUri(uri1, corpusRoot, { textHash: '0'.repeat(64) }).reason, /textHash mismatch/);
  assert.match(resolveEvidenceUri(uri1, corpusRoot, { textHash: 'deadbeef' }).reason, /malformed textHash/);
  assert.match(resolveEvidenceUri('analyzed://target-a/pdf-page-99#chars=1-2', corpusRoot).reason, /missing anchor/);
  assert.match(resolveEvidenceUri('analyzed://target-a/pdf-page-1#chars=1-999', corpusRoot).reason, /out of bounds/);
  assert.match(resolveEvidenceUri('analyzed://missing/pdf-page-1#chars=1-2', corpusRoot).reason, /missing or unreadable/);
  assert.match(resolveEvidenceUri('analyzed://../outside/pdf-page-1#chars=1-2', corpusRoot).reason, /invalid evidence URI/);
  assert.equal(resolveEvidenceUri('analyzed://target-a/pdf-page-1#chars=1-2', corpusRoot).status, 'resolved');
});

test('matchEvidence implements exact -> normalized -> fuzzy(8-gram, 0.8) -> number guard', () => {
  assert.deepEqual(matchEvidence(quote, `prefix ${quote} suffix`), { mode: 'exact', ratio: 1 });
  assert.deepEqual(matchEvidence('  The   GATEWAY\nfailure rate is 0.50 percent.  ', `x ${quote} y`), { mode: 'normalized', ratio: 1 });
  const fuzzy = matchEvidence('The gateway failure rate is 0.50 per cent.', 'The gateway failure rate is 0.50 percent.');
  assert.equal(fuzzy.mode, 'fuzzy');
  assert.ok(fuzzy.ratio >= 0.8);
  const changedNumber = matchEvidence('The gateway failure rate is 5.50 percent.', 'The gateway failure rate is 0.50 percent.');
  assert.equal(changedNumber.mode, 'none');
  assert.ok(changedNumber.ratio < 0.8);
  assert.deepEqual(matchEvidence('completely unrelated content', quote), { mode: 'none', ratio: 0 });
  assert.deepEqual(matchEvidence('', quote), { mode: 'none', ratio: 0 });
});

test('fuzzy match refuses a changed number even when n-gram overlap stays above 0.8', () => {
  const evidence = 'retry budget is 15 attempts and the gateway stays healthy';
  const result = matchEvidence('retry budget is 1 attempts and the gateway stays healthy', evidence);
  assert.equal(result.mode, 'none');
  assert.ok(result.ratio >= 0.8, `expected high overlap, got ${result.ratio}`);
});

test('verifyEvidence reports intact, unverified, moved, changed and missing states', async () => {
  const hash = await bodyHash(1);
  assert.deepEqual(RELOCATION_STATES, ['intact', 'moved', 'changed', 'missing', 'unverified']);

  const intact = verifyEvidence(uri1, corpusRoot, quote, { textHash: hash });
  assert.equal(intact.relocation, 'intact');
  assert.equal(intact.mode, 'exact');

  const unverified = verifyEvidence(uri1, corpusRoot, quote);
  assert.equal(unverified.relocation, 'unverified');

  const moved = verifyEvidence('analyzed://target-a/pdf-page-3#chars=1-14', corpusRoot, quote);
  assert.equal(moved.relocation, 'moved');
  assert.equal(moved.relocated.page, 1);

  const changed = verifyEvidence(uri1, corpusRoot, 'Retry policy uses four attempts.');
  assert.equal(changed.relocation, 'changed');

  const missing = verifyEvidence('analyzed://target-a/pdf-page-99#chars=1-2', corpusRoot, quote);
  assert.equal(missing.relocation, 'missing');
  assert.equal(missing.status, 'unresolved');
});
