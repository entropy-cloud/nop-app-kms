// src/deepsearch/verify.ts — deterministic citation verification (design §5), the core
// increment of the deepsearch layer. Runs entirely on local data: evidence entries carry
// pages and a 16-char content hash, so no external service is consulted.
//
// Rules (in order):
//   no-such-evidence    — citation [n] points outside the evidence ledger
//   untraceable-number  — a claim containing digits with NO quote (presumed fabricated:
//                         a number the model did not anchor to the evidence)
//   quote-mismatch      — quote found neither exactly, nor after normalization, nor as a
//                         fuzzy match (character 8-gram overlap >= 0.8) in the evidence text
//   page-mismatch       — the citation declares a page ("page 13", "p. 13", "第 13 页")
//                         that evidence.pages does not contain (skipped when evidence has
//                         no page data — absence is never read as a contradiction)
//
// A citation that passes everything is kept with verdict 'supported'; anything else lands
// in unsupported[] and the answer must surface it (degraded: partial-citations).

import { normalizeForMatch, declaredPages } from './normalize.ts';
import type { Citation, DeepsearchState, Evidence } from './state.ts';

const FUZZY_THRESHOLD = 0.8;
const SHINGLE = 8; // character n-gram width for the fuzzy overlap

export type MatchMode = 'exact' | 'normalized' | 'fuzzy' | 'none';

export function matchQuote(quote: string, fullText: string): { mode: MatchMode; ratio: number } {
  const rawQuote = (quote || '').trim();
  const rawText = fullText || '';
  if (!rawQuote) return { mode: 'none', ratio: 0 };
  if (rawText.includes(rawQuote)) return { mode: 'exact', ratio: 1 };

  const nq = normalizeForMatch(rawQuote);
  const nt = normalizeForMatch(rawText);
  if (nq && nt.includes(nq)) return { mode: 'normalized', ratio: 1 };

  const ratio = fuzzyRatio(nq, nt);
  if (ratio < FUZZY_THRESHOLD) return { mode: 'none', ratio };
  // Fuzzy leniency must never forgive a changed NUMBER: a flipped rate (0.50 -> 5.50)
  // keeps most 8-grams identical. Every number token in the quote must therefore appear
  // in the evidence text with digit boundaries (so "1" may not hide inside "15").
  for (const num of nq.match(/\d+(?:\.\d+)?/g) || []) {
    const boundary = new RegExp(`(?<![\\d.])${num}(?![\\d])`);
    if (!boundary.test(nt)) return { mode: 'none', ratio };
  }
  return { mode: 'fuzzy', ratio };
}

// Dependency-free approximation of a difflib-style ratio: how much of the (normalized)
// quote reappears verbatim in the text, measured over character 8-grams. Robust to a few
// scattered edits (the fuzzy case) while a rewritten sentence collapses toward 0.
//
// Residual risk, accepted by the design's fixed 0.8 threshold: a SINGLE word swapped in
// a short quote can stay above 0.8 and pass as fuzzy. Numbers — the high-stakes class —
// are guarded separately (number-containment below); semantic word flips inside a quote
// remain reader-visible because the quote travels with the citation into the answer.
function fuzzyRatio(needle: string, haystack: string): number {
  if (needle.length < SHINGLE) return haystack.includes(needle) ? 1 : 0;
  if (!haystack) return 0;
  const grams = new Set<string>();
  for (let i = 0; i + SHINGLE <= haystack.length; i++) grams.add(haystack.slice(i, i + SHINGLE));
  let hit = 0;
  let total = 0;
  for (let i = 0; i + SHINGLE <= needle.length; i++) {
    total += 1;
    if (grams.has(needle.slice(i, i + SHINGLE))) hit += 1;
  }
  return total ? hit / total : 0;
}

export function verifyCitations(state: DeepsearchState): {
  citations: Citation[];
  unsupported: Citation[];
} {
  const supported: Citation[] = [];
  const unsupported: Citation[] = [];
  for (const c of state.citations) {
    const verdict = verifyOne(c, state.evidence);
    if (verdict === 'supported') supported.push({ ...c, verdict });
    else unsupported.push({ ...c, verdict });
  }
  return { citations: supported, unsupported };
}

export function verifyOne(
  c: Citation,
  evidence: Evidence[],
): Exclude<Citation['verdict'], undefined> {
  const e = evidence.find((x) => x.n === c.n);
  if (!e) return 'no-such-evidence';

  const hasDigits = /\d/.test(c.claim);
  if (hasDigits && !c.quote) return 'untraceable-number';

  if (c.quote) {
    const { mode } = matchQuote(c.quote, e.fullText);
    if (mode === 'none') return 'quote-mismatch';
  }

  if (e.pages.length) {
    // Page declarations are read from the CLAIM only: a quote is the corpus's own verbatim
    // text, and cross-references inside it ("see page 13") are not the model's assertion.
    const declared = declaredPages(c.claim);
    const bad = declared.find((p) => !e.pages.includes(p));
    if (bad !== undefined) return 'page-mismatch';
  }

  return 'supported';
}
