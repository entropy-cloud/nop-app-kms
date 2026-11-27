# Evidence Matching Specification

Reusable contract for ingest and query packages. Both packages implement this sequence
independently (they must not import across package boundaries), so the observable result must be
identical for the same inputs.

## Inputs

- `quote`: a short verbatim passage from a source document.
- `evidenceText`: the canonical page section text being checked.
- `textHash`: optional sha256 of the page section body. When the caller supplies it, the resolver
  verifies it; when it is omitted, the resolver still returns the passage with `verified:false`.

## Match sequence

1. **Exact**: if `evidenceText.includes(quote)`, return `mode=exact, ratio=1`.
2. **Normalized**: collapse whitespace, strip control characters, lowercase; if the normalized
   quote is contained in the normalized evidence text, return `mode=normalized, ratio=1`.
3. **Fuzzy**: compute an 8-gram overlap ratio between normalized quote and evidence text. Accept
   only when the ratio is at least `0.8`.
4. **Number guard**: before accepting a fuzzy match, every numeric token in the quote
   (`\d+(?:\.\d+)?`) must appear in the evidence text with digit boundaries. A changed number
   invalidates the match even when the n-gram ratio stays above the threshold.
5. Otherwise return `mode=none` with the computed ratio.

## Locate-before-write

A generated claim or citation is written only after its quote matches at `exact` or `normalized`
mode against the canonical evidence text. Fuzzy-only matches produce a workitem, not a stored
fact. Generated metadata such as a chapter summary is never valid evidence by itself.

## Evidence URI

`analyzed://<target>/pdf-page-<N>#chars=<a>-<b>`

Byte semantics are shared by ingest and query; each package implements them independently and
never imports the other's resolver:

- `body` is the raw substring of `analyzed/<target>/conversion/full.md` starting immediately
  after the `</a>` closing tag of `<a id="pdf-page-N"></a>` and ending immediately before the
  next `<a id="pdf-page-` anchor (or EOF). It is never trimmed and never includes an anchor tag.
- `chars=a-b` are 0-indexed offsets into `body`, with `a` inclusive and `b` exclusive. The span
  is valid only when `0 <= a < b <= body.length`; a reversed or out-of-range span is unresolved.
- `textHash` is the full 64-hex sha256 of the UTF-8 bytes of `body` — not of the `[a,b)` span,
  not of an anchor tag, and not the 12-character chapter sidecar hash.

The resolver `tools/knowledge-query/src/evidence.ts` (`parseEvidenceUri`, `resolveEvidenceUri`)
percent-decodes the URI once, rejects empty/absolute/`..` targets and encoded traversal, locates
the exact anchor, slices `[a,b)` from `body`, and returns
`{status:'resolved', text, target, page, start, end, textHash, verified}`. A caller that supplies
`textHash` gets integrity verification: a mismatch is an explicit `unresolved` result. A caller
that omits it gets `verified:false` and no integrity check; the body-derived `textHash` is still
returned. A missing file, missing anchor, out-of-range offset, or path traversal is also an
explicit `unresolved` result. The resolver takes a `corpusRoot` and never reads outside it, and
never guesses a neighboring page or a different target.

## Reference implementation

`tools/knowledge-query/src/evidence.ts` (`parseEvidenceUri`, `resolveEvidenceUri`,
`matchEvidence`) and `tools/knowledge-query/src/deepsearch/verify.ts` (`matchQuote`, number-token
guard). The caller contract and design rationale live in `docs/design/kms-improvement-design.md` §4.
