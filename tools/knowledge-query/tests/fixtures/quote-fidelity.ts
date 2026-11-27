// tests/fixtures/quote-fidelity.ts — WI9-owned matcher-mode corpus. WI10 reuses this
// corpus for its locate-before-write gate; do not mint a second corpus. Each case pins
// the expected `mode` of the shared exact -> normalized -> fuzzy(0.8) + number-guard ladder.

import type { MatchMode } from '../../src/deepsearch/verify.ts';

export interface QuoteFidelityCase {
  id: string;
  quote: string;
  evidenceText: string;
  mode: MatchMode;
}

export const FIDELITY_EVIDENCE_TEXT =
  'The sync window is assessed per transaction on the provider side.\n' +
  '<a id="pdf-page-13"></a>\n' +
  'Regional rates are published per program tier; the consumer rate is 0.50 % for domestic transactions.';

export const QUOTE_FIDELITY_CORPUS: readonly QuoteFidelityCase[] = [
  {
    id: 'exact',
    quote: 'assessed per transaction on the provider side',
    evidenceText: FIDELITY_EVIDENCE_TEXT,
    mode: 'exact',
  },
  {
    id: 'normalized-only',
    quote: 'the consumer rate is ０．５０%',
    evidenceText: FIDELITY_EVIDENCE_TEXT,
    mode: 'normalized',
  },
  {
    id: 'fuzzy-accepted',
    quote:
      'Regional rates are published per program tier; the consumer fee is 0.50 % for domestic transactions.',
    evidenceText: FIDELITY_EVIDENCE_TEXT,
    mode: 'fuzzy',
  },
  {
    id: 'fuzzy-rejected-by-number-guard',
    quote:
      'Regional rates are published per program tier; the consumer rate is 5.50 % for domestic transactions.',
    evidenceText: FIDELITY_EVIDENCE_TEXT,
    mode: 'none',
  },
  {
    id: 'no-match',
    quote: 'Operators pay a flat monthly subscription regardless of volume.',
    evidenceText: FIDELITY_EVIDENCE_TEXT,
    mode: 'none',
  },
];
