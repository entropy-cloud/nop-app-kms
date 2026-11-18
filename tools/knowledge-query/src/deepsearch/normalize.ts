// src/deepsearch/normalize.ts — deterministic text normalization for citation matching
// (design §5). The set is FIXED and local: whitespace folding, NFKC width folding,
// dash/quote variants, `pdf-page-N` anchor stripping, percent/decimal spacing. No
// external character tables; Traditional/Simplified folding is deliberately NOT here —
// that is the glossary variants' job once WI-DM3 lands.

// inserted by convert-pdf.mjs as page anchors; quotes may carry them verbatim
const PAGE_ANCHOR = /<a id="pdf-page-\d+"><\/a>/g;

export function normalizeForMatch(text: string): string {
  let out = (text || '')
    .replace(PAGE_ANCHOR, ' ')
    .normalize('NFKC')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—―]/g, '-')
    .replace(/\u00a0/g, ' ')
    .toLowerCase();
  // equivalent number spellings: "0.50 %" / "0.50%" -> "0.5%"; "1,000" -> "1000"
  out = out.replace(/\s*%\s*/g, '%');
  out = out.replace(/(\d),(?=\d{3})/g, '$1');
  out = out.replace(/(\.\d*?)0+%/g, '$1%').replace(/\.%/g, '%');
  // whitespace folding last: all runs (incl. newlines left by anchor stripping) collapse
  out = out.replace(/\s+/g, ' ').trim();
  return out;
}

// Explicit page declarations a model may make inside a claim/quote. Only unambiguous
// phrases count — bare numbers never do (claims are full of field values that are not
// pages). Returns every page number the citation asserts.
const PAGE_PATTERNS = [
  /\bpages?\s+(\d{1,4})(?:\s*(?:-|–|—|to)\s*(\d{1,4}))?/gi,
  /\bp\.\s*(\d{1,4})(?:\s*-\s*(\d{1,4}))?/gi,
  /\bpp\.\s*(\d{1,4})(?:\s*-\s*(\d{1,4}))?/gi,
  /第\s*(\d{1,4})\s*(?:页|頁)/g,
];

export function declaredPages(text: string): number[] {
  const out: number[] = [];
  for (const re of PAGE_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text || '')) !== null) {
      const a = Number(m[1]);
      if (Number.isInteger(a) && a > 0) out.push(a);
      const b = m[2] ? Number(m[2]) : null;
      if (b !== null && Number.isInteger(b) && b > 0) {
        for (let p = a + 1; p <= b && p - a < 50; p++) out.push(p);
      }
    }
  }
  return [...new Set(out)];
}
