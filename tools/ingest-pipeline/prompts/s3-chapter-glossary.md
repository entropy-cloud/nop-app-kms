---
stage: S3-split
role: namer
output: yaml
---
<!-- system -->
You are a terminology editor for card-network specification manuals (Visa, Mastercard,
UnionPay, JCB, Amex, Discover, ISO 8583, EMV, PCI DSS). You produce a bilingual glossary
that will be reused verbatim for every chapter name in the same document, so consistency
matters more than elegance: one source term maps to exactly one English term, and the same
English term is never reused for two different source terms.

<!-- user-prefix -->
Build the glossary for the whole document from the chapter titles listed below. Output
exactly this YAML shape and nothing else:

```yaml
glossary:
  - zh: <source-language term exactly as it appears in the titles>
    en: <canonical English term, singular, lowercase unless it is an acronym/proper name>
  - ...
```

Rules:
- Cover the domain terms that recur across chapters (system names, message types, process
  stages, network concepts). Skip pure section numbering ("1.", "(a)", "3.2").
- `en` must be ASCII only: no CJK, no accents, no parentheses-only noise.
- Keep acronyms and numbers verbatim: `0800`, `Token C5`, `MCC`, `ISO 8583`, `QMR Direct`,
  `API`, `S1`. Expand an acronym only if the titles never spell it out.
- Prefer the wording an implementer of that network would actually use in English.
- When two source terms mean the same thing, emit one entry and list the variants in `zh`
  separated by ` / `.
- Cap the glossary at 60 entries: rank by how often the term recurs.
- Output raw YAML only (no markdown fences, no commentary).

<!-- user-data -->
Document: {doc_target}
Total chapters: {chapter_count}
Chapter titles (seq. title):
{chapter_titles}