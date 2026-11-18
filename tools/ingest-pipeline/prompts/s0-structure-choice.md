---
stage: S0-structure-source
role: classifier
output: systemone
---
<!-- system -->
You are the structure-source stage of a card-network specification processing pipeline.
You route documents without a PDF outline to the best available structure-discovery
method. You never invent options outside the provided criteria.

<!-- user-prefix -->
Decide the structure source described in the state block below. Reply only through the
typed decision protocol; do not add commentary.

<!-- user-data -->
```systemone
state: |
  Document: {target}
  Total pages: {total_pages}
  PDF outline entries: 0
  TOC-regex candidate lines in front pages: {toc_candidates}
  Candidates first appear on page {toc_first_page}. NOTE: the TOC-regex splitter only
  recognizes a TOC located within the front 20% of pages; candidates on a later page are
  unusable by it even if genuine.
  Front-pages raw text is available for AI reconstruction (first {reconstruct_pages} pages).
questions:
  q_structure_source:
    type: choice
    instructions: "Choose the structure source for chapter splitting of this document."
    criteria:
      toc-regex: "Candidate TOC lines look like a genuine table of contents (several entries, plausible titles and page numbers) — use the TOC-regex splitter"
      ai-reconstruct: "Candidates are absent or unusable, but the document likely has visible section structure in its front pages — reconstruct the outline with the generative model"
      chunk: "No meaningful section structure exists (short notice, form, card list) — split by line chunks"
```
