// tests/evidence.test.ts — WI9 evidence URI resolver and shared matcher. Fixture body
// semantics are pinned by literal bytes and a hardcoded whole-body hash so a change to
// trimming, offsets, or hash scope fails the test instead of silently shifting offsets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  parseEvidenceUri,
  resolveEvidenceUri,
  matchEvidence,
  type EvidenceResolution,
} from '../src/evidence.ts';
import { matchQuote } from '../src/deepsearch/verify.ts';
import { QUOTE_FIDELITY_CORPUS } from './fixtures/quote-fidelity.ts';

const FULL_MD = [
  'Fee schedule preamble.',
  '',
  '<a id="pdf-page-13"></a>',
  'Alpha body 0123456789.',
  'Second line of alpha.',
  '',
  '<a id="pdf-page-14"></a>',
  'Beta body 9876543210.',
  '',
].join('\n');

// body = RAW bytes after the closing </a> up to the next anchor (or EOF). No trimming.
const BODY13 = '\nAlpha body 0123456789.\nSecond line of alpha.\n\n';
const BODY14 = '\nBeta body 9876543210.\n';
const BODY13_HASH = '1dc1612598408f62ed0338eccea64c2a83214bca2aa7c8c97c81f57dbf6ba385';
const BODY14_HASH = '1834ea95a2f3806c2386272c580ef3f6650d06b7488ae35c9b5a17aa48919279';
const URI13 = 'analyzed://org-b/fee-doc/pdf-page-13#chars=12-22';

function fixture(t: any): string {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-evidence-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const conversion = path.join(root, 'org-b', 'fee-doc', 'conversion');
  mkdirSync(conversion, { recursive: true });
  writeFileSync(path.join(conversion, 'full.md'), FULL_MD);
  return root;
}

function expectResolved(resolution: EvidenceResolution) {
  if (resolution.status !== 'resolved')
    assert.fail(`expected resolved, got ${JSON.stringify(resolution)}`);
  return resolution;
}

function expectUnresolved(resolution: EvidenceResolution) {
  if (resolution.status !== 'unresolved')
    assert.fail(`expected unresolved, got ${JSON.stringify(resolution)}`);
  return resolution;
}

void test('parseEvidenceUri: percent-decodes once and returns target/page/start/end', () => {
  assert.deepEqual(parseEvidenceUri('analyzed://org-b/fee%2Ddoc/pdf-page-13#chars=12-22'), {
    target: 'org-b/fee-doc',
    page: 13,
    start: 12,
    end: 22,
  });
  assert.deepEqual(parseEvidenceUri(URI13), {
    target: 'org-b/fee-doc',
    page: 13,
    start: 12,
    end: 22,
  });
});

void test('parseEvidenceUri: accepts nop-code:<symbolId> refs', () => {
  assert.deepEqual(parseEvidenceUri('nop-code:nop.NabcService.findPage'), {
    scheme: 'nop-code',
    symbolId: 'nop.NabcService.findPage',
  });
  assert.deepEqual(parseEvidenceUri('nop-code:x/y.z_1'), {
    scheme: 'nop-code',
    symbolId: 'x/y.z_1',
  });
});

void test('parseEvidenceUri: rejects malformed or unsafe nop-code refs', () => {
  const bad = [
    'nop-code:',
    'nop-code: has space',
    'nop-code:sym bol',
    'nop-code:sym#fragment',
    'nop-code:sym?q=1',
    'nop-code:%2e%2e/x',
    'nop-code:..\\..\\etc',
    'nop-code:a/../b',
    'nop-code:a/./b',
    'nop-code:has\nnewline',
  ];
  for (const uri of bad) {
    assert.throws(() => parseEvidenceUri(uri), /invalid evidence URI/, uri);
  }
});

void test('resolveEvidenceUri: nop-code resolves honestly unresolved while the external resolver is absent', () => {
  const out = expectUnresolved(
    resolveEvidenceUri('nop-code:nop.NabcService.findPage', '/tmp/nonexistent-corpus'),
  );
  assert.match(out.reason, /nop-code resolver absent/);
  assert.match(out.reason, /nop\.NabcService\.findPage/);
  assert.equal('text' in out, false, 'no fabricated resolution');
  // malformed nop-code refs land in the same unresolved channel with the parse reason
  const bad = expectUnresolved(resolveEvidenceUri('nop-code:', '/tmp/nonexistent-corpus'));
  assert.match(bad.reason, /empty nop-code symbol id/);
});

void test('parseEvidenceUri: rejects malformed, unsafe, and encoded-traversal URIs', () => {
  const bad = [
    '',
    'not-a-uri',
    'analyzed://org-b/fee-doc/pdf-page-13',
    'analyzed://org-b/fee-doc/pdf-page-13#chars=abc-22',
    'analyzed://org-b/fee-doc/pdf-page-0#chars=0-1',
    'analyzed://org-b/fee-doc/pdf-page--1#chars=0-1',
    'analyzed://org-b/fee-doc/pdf-page-13#chars=22-12',
    'analyzed://org-b/fee-doc/pdf-page-13#chars=12-12',
    'analyzed:///etc/passwd/pdf-page-13#chars=0-1',
    'analyzed://../outside/pdf-page-13#chars=0-1',
    'analyzed://org-b/../outside/pdf-page-13#chars=0-1',
    'analyzed://..%2f..%2fetc/pdf-page-13#chars=0-1',
    'analyzed://org-b%2Ffee-doc/pdf-page-13#chars=0-1',
    'analyzed://org-b%5cfee-doc/pdf-page-13#chars=0-1',
    'analyzed://%2e%2e/outside/pdf-page-13#chars=0-1',
    'analyzed://%252e%252e/outside/pdf-page-13#chars=0-1',
  ];
  for (const uri of bad) {
    assert.throws(() => parseEvidenceUri(uri), /invalid evidence URI/, uri);
  }
});

void test('resolveEvidenceUri: resolves a span with a supplied textHash', (t) => {
  const root = fixture(t);
  const resolved = expectResolved(resolveEvidenceUri(URI13, root, { textHash: BODY13_HASH }));
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.text, '0123456789');
  assert.equal(resolved.target, 'org-b/fee-doc');
  assert.equal(resolved.page, 13);
  assert.equal(resolved.start, 12);
  assert.equal(resolved.end, 22);
  assert.equal(resolved.textHash, BODY13_HASH);
  assert.equal(resolved.verified, true);
  assert.equal(BODY13_HASH.length, 64);
  assert.match(resolved.textHash, /^[0-9a-f]{64}$/);
  assert.equal(resolved.textHash, createHash('sha256').update(BODY13, 'utf8').digest('hex'));
});

void test('resolveEvidenceUri: a supplied hash is compared case-insensitively', (t) => {
  const root = fixture(t);
  const resolved = expectResolved(
    resolveEvidenceUri(URI13, root, { textHash: BODY13_HASH.toUpperCase() }),
  );
  assert.equal(resolved.verified, true);
});

void test('resolveEvidenceUri: without a textHash it still returns the body-derived hash, verified:false', (t) => {
  const root = fixture(t);
  const resolved = expectResolved(resolveEvidenceUri(URI13, root));
  assert.equal(resolved.text, '0123456789');
  assert.equal(resolved.textHash, BODY13_HASH);
  assert.equal(resolved.verified, false);
  // 0-indexed, inclusive start: the raw leading newline is not trimmed away.
  const rawStart = expectResolved(
    resolveEvidenceUri('analyzed://org-b/fee-doc/pdf-page-13#chars=0-1', root),
  );
  assert.equal(rawStart.text, '\n');
  assert.equal(rawStart.verified, false);
});

void test('resolveEvidenceUri: hashes the whole body of the second anchor, not the span', (t) => {
  const root = fixture(t);
  const resolved = expectResolved(
    resolveEvidenceUri('analyzed://org-b/fee-doc/pdf-page-14#chars=1-10', root, {
      textHash: BODY14_HASH,
    }),
  );
  assert.equal(resolved.text, 'Beta body');
  assert.equal(resolved.textHash, BODY14_HASH);
  assert.equal(resolved.textHash, createHash('sha256').update(BODY14, 'utf8').digest('hex'));
});

void test('resolveEvidenceUri: a wrong textHash is unresolved', (t) => {
  const root = fixture(t);
  const bad = expectUnresolved(resolveEvidenceUri(URI13, root, { textHash: '0'.repeat(64) }));
  assert.match(bad.reason, /textHash mismatch/);
});

void test('resolveEvidenceUri: missing file, missing anchor, and out-of-range offsets are unresolved', (t) => {
  const root = fixture(t);
  const missingFile = expectUnresolved(
    resolveEvidenceUri('analyzed://org-b/no-doc/pdf-page-13#chars=0-1', root),
  );
  assert.match(missingFile.reason, /full\.md/);

  const missingAnchor = expectUnresolved(
    resolveEvidenceUri('analyzed://org-b/fee-doc/pdf-page-99#chars=0-1', root),
  );
  assert.match(missingAnchor.reason, /pdf-page-99/);

  for (const range of ['0-48', '46-48', '47-48']) {
    const uri = `analyzed://org-b/fee-doc/pdf-page-13#chars=${range}`;
    const out = expectUnresolved(resolveEvidenceUri(uri, root));
    assert.match(out.reason, /out of bounds/, uri);
  }
});

void test('resolveEvidenceUri: encoded traversal and resolved-path escape are unresolved', (t) => {
  const root = fixture(t);
  for (const target of [
    '..%2f..%2fetc',
    '%2e%2e',
    'org-b%2Ffee-doc',
    'org-b%5cfee-doc',
    '%252e%252e',
  ]) {
    const uri = `analyzed://${target}/pdf-page-13#chars=0-1`;
    const bad = expectUnresolved(resolveEvidenceUri(uri, root));
    assert.match(bad.reason, /invalid evidence URI/, uri);
  }
  // target `.` parses, but path.resolve puts it at the root, not inside root + sep.
  const escaped = expectUnresolved(resolveEvidenceUri('analyzed://./pdf-page-13#chars=0-1', root));
  assert.match(escaped.reason, /escapes corpus root/);
});

void test('resolveEvidenceUri: never falls back to a neighboring page or target', (t) => {
  const root = fixture(t);
  const bad = expectUnresolved(
    resolveEvidenceUri('analyzed://org-b/fee-doc/pdf-page-99#chars=0-1', root),
  );
  assert.equal(bad.status, 'unresolved');
  assert.equal('text' in bad, false);
});

void test('matchEvidence: pinned quote-fidelity corpus modes', () => {
  assert.deepEqual(
    QUOTE_FIDELITY_CORPUS.map((c) => c.id),
    ['exact', 'normalized-only', 'fuzzy-accepted', 'fuzzy-rejected-by-number-guard', 'no-match'],
  );
  for (const c of QUOTE_FIDELITY_CORPUS) {
    assert.equal(matchEvidence(c.quote, c.evidenceText).mode, c.mode, c.id);
    assert.deepEqual(
      matchEvidence(c.quote, c.evidenceText),
      matchQuote(c.quote, c.evidenceText),
      c.id,
    );
  }
});
