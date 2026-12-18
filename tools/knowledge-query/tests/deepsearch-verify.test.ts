// tests/deepsearch-verify.test.ts — deterministic citation verification (WI-DS2, design
// §5): every forged citation class lands in unsupported, every honest match mode passes,
// and the normalization set behaves on the design's fixed list of equivalences.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeForMatch, declaredPages } from '../src/deepsearch/normalize.ts';
import { matchQuote, verifyCitations, verifyOne } from '../src/deepsearch/verify.ts';
import { initialState, type Citation } from '../src/deepsearch/state.ts';

const EVIDENCE_TEXT =
  'The sync window is assessed per transaction on the provider side.\n' +
  '<a id="pdf-page-13"></a>\n' +
  'Regional rates are published per program tier; the consumer rate is 0.50 % for domestic transactions.';

const EV = {
  n: 1,
  chunkId: 11,
  doc: 'org-b/fee-doc',
  chapter: '001-fee.md',
  ord: 0,
  kind: 'text',
  title: 'Sync Window Assessment',
  pages: [13, 14],
  textHash: 'abc123',
  snippet: '',
  fullText: EVIDENCE_TEXT,
};

// ---------- normalization (design §5 fixed set) ----------

void test('normalize: whitespace folding collapses runs and newlines', () => {
  assert.equal(normalizeForMatch('a  b\t\nc'), 'a b c');
});

void test('normalize: NFKC folds full-width to half-width', () => {
  assert.equal(normalizeForMatch('ＦＥＥ：０．５'), 'fee:0.5');
});

void test('normalize: dash and quote variants fold to ASCII', () => {
  assert.equal(normalizeForMatch('fee—based “rate”'), 'fee-based "rate"');
  assert.equal(normalizeForMatch('operator–initiated ‘charge’'), "operator-initiated 'charge'");
});

void test('normalize: pdf-page anchors are stripped before matching', () => {
  const withAnchor = 'rates<a id="pdf-page-13"></a> per tier';
  assert.equal(normalizeForMatch(withAnchor), 'rates per tier');
  assert.equal(normalizeForMatch('rates per tier'), 'rates per tier');
});

void test('normalize: percent spacing and trailing zeros are equivalent', () => {
  assert.equal(normalizeForMatch('0.50 %'), normalizeForMatch('0.5%'));
  assert.equal(normalizeForMatch('1.00%'), normalizeForMatch('1%'));
  assert.equal(normalizeForMatch('1,000bps'), normalizeForMatch('1000bps'));
});

// ---------- matchQuote ladder ----------

void test('matchQuote: exact hit on raw text', () => {
  assert.equal(matchQuote('assessed per transaction', EVIDENCE_TEXT).mode, 'exact');
});

void test('matchQuote: normalized hit through width/anchor/percent variants', () => {
  assert.equal(
    matchQuote('the consumer rate is ０．５０ %', EVIDENCE_TEXT).mode,
    'normalized',
    'full-width digits + spaced percent normalize to the evidence text',
  );
  assert.equal(
    matchQuote('regional rates are published per program tier', EVIDENCE_TEXT).mode,
    'normalized',
    'an anchor between sentences must not break the normalized match',
  );
});

void test('matchQuote: fuzzy accepts a small edit in a long quote, rejects rewrites', () => {
  const slightlyEdited = matchQuote(
    'Regional rates are published per program tier; the consumer fee is 0.50 % for domestic transactions.',
    EVIDENCE_TEXT,
  );
  assert.equal(
    slightlyEdited.mode,
    'fuzzy',
    `one-word edit stays >= 0.8 (got ${slightlyEdited.ratio})`,
  );

  const rewritten = matchQuote(
    'Operators pay a flat monthly subscription regardless of volume.',
    EVIDENCE_TEXT,
  );
  assert.equal(rewritten.mode, 'none', 'an invented sentence must not fuzzy-match');
});

void test('matchQuote: fuzzy never forgives a flipped number', () => {
  const flipped = matchQuote(
    'Regional rates are published per program tier; the consumer rate is 5.50 % for domestic transactions.',
    EVIDENCE_TEXT,
  );
  assert.equal(flipped.mode, 'none', '0.50 -> 5.50 fails the number-containment guard');
});

// ---------- page declaration extraction ----------

void test('declaredPages: recognises page/p./pp./第N页 phrases and ranges', () => {
  assert.deepEqual(declaredPages('defined on page 13 of the manual'), [13]);
  assert.deepEqual(declaredPages('see p. 14'), [14]);
  assert.deepEqual(declaredPages('pages 13-15 list the codes'), [13, 14, 15]);
  assert.deepEqual(declaredPages('详见第 13 页'), [13]);
  assert.deepEqual(declaredPages('the fee is 0.55 percent'), [], 'bare numbers are never pages');
});

// ---------- verifyCitations: the four forgery classes ----------

function stateWith(citations: Citation[]) {
  const state = initialState('q', null);
  state.evidence = [EV];
  state.citations = citations;
  return state;
}

void test('verify: citation pointing outside the ledger -> no-such-evidence', () => {
  const { unsupported } = verifyCitations(
    stateWith([{ n: 9, claim: 'anything', quote: 'assessed per transaction' }]),
  );
  assert.equal(unsupported.length, 1);
  assert.equal(unsupported[0].verdict, 'no-such-evidence');
});

void test('verify: digit-bearing claim with no quote -> untraceable-number', () => {
  const { unsupported } = verifyCitations(
    stateWith([{ n: 1, claim: 'the consumer rate is 0.55 percent', quote: null }]),
  );
  assert.equal(unsupported[0].verdict, 'untraceable-number');
});

void test('verify: meaning-altering forgery (multiple edits) -> quote-mismatch', () => {
  const { unsupported } = verifyCitations(
    stateWith([
      {
        n: 1,
        claim: 'the fee is refunded to the consumer',
        quote: 'The sync window is waived per transaction and refunded to the consumer side.',
      },
    ]),
  );
  assert.equal(unsupported[0].verdict, 'quote-mismatch');
});

void test('verify: swapped number in quote (forgery) -> quote-mismatch', () => {
  const { unsupported } = verifyCitations(
    stateWith([
      {
        n: 1,
        claim: 'the consumer rate',
        quote: 'the consumer rate is 5.50 % for domestic transactions',
      },
    ]),
  );
  assert.equal(
    unsupported[0].verdict,
    'quote-mismatch',
    '0.50 -> 5.50 is not a normalization equivalence',
  );
});

void test('verify: unrelated sentence as quote -> quote-mismatch', () => {
  const { unsupported } = verifyCitations(
    stateWith([
      {
        n: 1,
        claim: 'escalations work thus',
        quote: 'A escalation may be initiated within 120 days.',
      },
    ]),
  );
  assert.equal(unsupported[0].verdict, 'quote-mismatch');
});

void test('verify: declared page outside evidence pages -> page-mismatch', () => {
  const { unsupported } = verifyCitations(
    stateWith([
      {
        n: 1,
        claim: 'rates are published on page 99',
        quote: 'Regional rates are published per program tier',
      },
    ]),
  );
  assert.equal(unsupported[0].verdict, 'page-mismatch');
});

void test('verify: declared page inside evidence pages -> supported', () => {
  const { citations, unsupported } = verifyCitations(
    stateWith([
      {
        n: 1,
        claim: 'rates are published on page 13',
        quote: 'Regional rates are published per program tier',
      },
    ]),
  );
  assert.equal(unsupported.length, 0);
  assert.equal(citations[0].verdict, 'supported');
});

void test('verify: no page data never contradicts (absence is not evidence)', () => {
  const verdict = verifyOne({ n: 1, claim: 'see page 77', quote: 'transaction' }, [
    { ...EV, pages: [] },
  ]);
  assert.equal(verdict, 'supported');
});

void test('verify: honest citations across all three match modes -> supported', () => {
  const { citations, unsupported } = verifyCitations(
    stateWith([
      { n: 1, claim: 'verbatim', quote: 'assessed per transaction on the provider side' },
      { n: 1, claim: 'normalized', quote: 'the consumer rate is ０．５０%' },
      {
        n: 1,
        claim: 'fuzzy',
        quote:
          'Regional rates are published per program tier; the consumer fee is 0.50 % for domestic transactions.',
      },
    ]),
  );
  assert.deepEqual(unsupported, []);
  assert.equal(citations.length, 3);
  assert.ok(citations.every((c) => c.verdict === 'supported'));
});
