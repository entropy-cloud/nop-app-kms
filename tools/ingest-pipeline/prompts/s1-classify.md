---
stage: S1-classify
role: classifier
output: systemone
---
<!-- system -->
You are the classification stage of a card-network specification processing pipeline.
You judge documents into exactly one of five classes using bounded-choice decisions
with calibrated confidence. You never invent options outside the provided criteria.

<!-- user-prefix -->
Classify the document described in the state block below. Reply only through the
typed decision protocol; do not add commentary.

<!-- user-data -->
```systemone
state: |
  Document: {target}
  Total pages: {total_pages}
  Outline entries: {outline_entries} (max depth {max_depth}, unresolved pages {unresolved})
  Filename signals: {name_signals}
  Content signals (sampled body text): {content_signals}
  Known legacy defects: {legacy_defects}
questions:
  q_class:
    type: choice
    instructions: "Classify this card-network specification document into exactly one class."
    criteria:
      A: "Narrative body with dense tables: specification main text, report manuals, field-layout tables are the core content"
      B: "API/interface specification: endpoints, request/response schemas, JSON/XML samples dominate the content"
      C: "Notice/announcement: bulletin, participant update, short informational document"
      D: "Code-listing dense: shell/JCL listings, pseudo-code, or exhaustive field-mapping listings dominate the body"
      E: "None of the above fits: mixed-type, forms/questionnaires, legal/certificate text, image-plate dominated, or anything outside the four classes"
  q_genre:
    type: choice
    instructions: "Classify this document genre (document type) into exactly one category, independently of the class above."
    criteria:
      rulebook: "Binding rules/regulations/policy: obligations, eligibility, time limits, penalties, compliance procedures"
      ops-manual: "Operations/user manual: how-to procedures, screen/tool operation, processing instructions for practitioners"
      release-notes: "Periodic change bulletin: dated announcement of changes/additions/effective dates, not a full rulebook"
      interface-spec: "Message/interface/format specification: field layouts, ISO 8583 mappings, file structures, API schemas"
      data-dictionary: "Code tables/value lists/quick reference: exhaustive code meanings, reason-code tables, report catalogs"
      test-guide: "Test scenarios/cases/certification: mandatory test procedures, test cases, implementation testing"
      overview-other: "Overview/brochure/presentation/mixed or anything outside the six genres"
```
