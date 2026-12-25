# Evaluation fixture notices

Provenance for the knowledge-query retrieval evaluation fixtures in this directory.

## `NIST.SP.800-63b-4.pdf`

- Title: *NIST SP 800-63B-4, Digital Identity Guidelines: Authentication and Authenticator Management* (July 2025)
- Authors: David Temoshok, James L. Fenton, Yee-Yin Choong, Naomi Lefkovitz, Andrew Regenscheid, Ryan Galluzzo, Justin Richer (NIST / Altmode Networks / Bespoke Engineering)
- Source: <https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-63b-4.pdf>
- DOI: <https://doi.org/10.6028/NIST.SP.800-63B-4>
- Catalog: <https://csrc.nist.gov/pubs/sp/800/63/b/4/final>
- Pages: 129 (all embedded text; original PDF bytes unmodified)
- SHA-256: `d9ab89576b5ae2cfb3ba37781110788dea27a85a5079496dbfc1a79834670afd`
- License: **U.S. federal government work, public domain in the United States** (17 U.S.C. § 105). The publication itself states on page 3: *"This publication may be used by nongovernmental organizations on a voluntary basis and is not subject to copyright in the United States. Attribution would, however, be appreciated by NIST."* Attribution: Temoshok et al. (2025), NIST SP 800-63B-4, DOI 10.6028/NIST.SP.800-63B-4.
- Why this document: a public-domain, clause-heavy technical specification with numbered requirements (AAL1–3, SHALL/SHOULD, OTP/passkey/session/recovery rules), suitable for retrieval evaluation without redistribution restrictions.

## `nist-sp-800-63b-4.questions.json`

- **140 questions**: 72 `local` (answerable from one page) and 68 `synthesis` (the answer requires evidence spread over 2–5 pages and cannot be answered from any single page alone).
- **Authored in this review, not by qwen4.** The questions, answer keys, page assignments, and evidence quotes were written directly by the evaluation author (the reviewing assistant) while reading the NIST PDF. No separate question-generation model was used. The previous 24-question set was generated from evidence pages by local qwen4 and has been withdrawn: that construction makes the question wording echo the gold page and inflates lexical-channel metrics. The file was replaced, not kept alongside.
- Fields:
  - `qid`: `L001`–`L072` (local) or `S001`–`S068` (synthesis)
  - `kind`: `local` | `synthesis`
  - `doc_id`: `nist__sp800-63b-4__digital-identity-guidelines-authentication-and-authenticator-management`
  - `question`: the retrieval query
  - `answer_key`: expected answer / rubric (for answer judging)
  - `key_phrases`: 1–5 short phrases that must be present in the supporting text
  - `evidence_pages`: 1-based PDF page numbers. Local questions have exactly one; synthesis questions have 2–5.
  - `evidence_quotes`: verbatim short spans from the listed pages; each is validated to occur on at least one of that question's `evidence_pages`. Used for text-only evidence checks (no LLM judge).
- Question mix: definitions, thresholds, SHALL/SHOULD requirements, lists, conditionals, roles, lifecycle/recovery rules, usability guidance, change-log items, plus scenario, comparison, and cross-section synthesis questions (timeout ladder, failure-attempt ceilings, entropy comparison, AAL2/AAL3 differences, email for OOB vs recovery, etc.).
- Coverage: 72 distinct pages of 129; all evidence quotes and key phrases are asserted to occur verbatim (whitespace-normalized) on their `evidence_pages`.
- Construction check: every `local` question has exactly one gold page; every `synthesis` question has 2–5 gold pages and no single one of its evidence pages contains all of its key phrases (a mechanical proxy that it is not a single-page lookup).

### Baseline (real `tools/knowledge-query/src/search.ts`, default config)

Index construction (same as the earlier smoke check): one PDF page per chapter; `splitLongText(page.text, config.index['max-chunk-chars']=6000, 0.1)`; real `openStore` FTS5 trigram + `embedTextFor` + `search()`; 129 pages → 129 chunks, average 2245 characters. Embedding model `Qwen3-Embedding-0.6B`.

| Slice | n | PageHit@5 | GoldPageRecall@5 | AllGoldPages@5 | MRR@10 | KeyPhraseRecall@5 | QuoteRecall@5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| all | 140 | 0.914 | 0.791 | 0.657 | 0.741 | 0.808 | 0.800 |
| local | 72 | 0.917 | 0.917 | 0.917 | 0.733 | 0.924 | 0.917 |
| synthesis | 68 | 0.912 | 0.659 | 0.382 | 0.749 | 0.687 | 0.675 |

- `PageHit@5` = at least one gold page appears in the top 5. For a local question this is the gold page; for a synthesis question it means at least one of its required pages surfaced (it does not mean the question is answerable from that one page).
- `GoldPageRecall@5` = mean of |gold pages found in top 5| / |gold pages|.
- `AllGoldPages@5` = all required pages appear in top 5.
- `MRR@10` = reciprocal rank of the first hit that covers a gold page.
- `KeyPhraseRecall@5` / `QuoteRecall@5` = fraction of listed key phrases / evidence quotes found in the concatenated top-5 chunk text.
- Per-question results: `~/ai/movo-vs-kms-eval/results/nist_v2_kms_smoke.json`; run: `node --experimental-strip-types ~/ai/movo-vs-kms-eval/scripts/kms_nist_questions_v2_check.mjs`.
- These numbers are not comparable with the withdrawn 24-question qwen4 set: the question population, evidence unit (multi-page gold), and metrics changed.

### Why the "KMS chunks are short" observation was an artifact

- `max-chunk-chars` in `tools/knowledge-query/config.default.yaml` is an **upper bound**, default 6000, not a target. The chunker first splits a chapter at markdown headings and only then applies `splitLongText` to each section (`tools/knowledge-query/src/chunk.ts`, `markdownSections` / `chunkDoc`).
- The card-corpus and NIST smoke harnesses bypassed `chunkDoc` and fed **one PDF page as a chapter** (`kms_build_index.mjs`: `for (const p of docPages) splitLongText(p.text, 6000, 0.1)`). Since pages are shorter than 6000 characters, each page became exactly one chunk. The reported 1933-character average for the card corpus (and 2245 for NIST) is the average page length under that harness, not a KMS chunk-size limit.
- The limit is configurable: `config.index.max-chunk-chars` (validated positive integer) and `config.index.chunk-overlap`. But raising it alone cannot change an index built from one-page chapters; longer chapters or grouping pages are also needed. Changing chunking also changes what the query embedding sees: before the 2026-12-25 code fix, `embedTextFor` sent only `text.slice(0, 2000)` of the body to the embedding model (now 6000 — see the code-level follow-up below).
- Measured on NIST (same 140 questions, real `splitLongText` + `search`): page chapters 129 chunks / average 2245; `max-chunk-chars=12000` changes nothing; grouping two pages per chapter (max 6000) gives 68 chunks / average 4260; four pages (max 12000) gives 33 chunks / average 8781. QuoteRecall@5 falls 0.800 → 0.760 → 0.740 (and 0.642 → 0.414 → 0.251 when each hit is capped at 2000 chars). So chunk size is a real, adjustable design choice, not a fixed 1933 limit — but longer chunks are not automatically better on this set. Results: `~/ai/movo-vs-kms-eval/results/nist_v2_chunk_variants.json`.

## `rounds/` — iterative qwen4/KMS question batches

Seven additional hand-authored batches live in `rounds/`: R1 40 questions (24 local + 16 synthesis), R2 30 (20 + 10), R3 30 (20 + 10), R4 30 (20 + 10), R5 30 (20 + 10), R6 30 (20 + 10), R7 30 (20 + 10). With the base 140 there are **360 unique questions** covering 117 of 129 pages. The `qid` scheme is `R<n>-L###` / `R<n>-S###`; all other fields match the base file and pass the same quote/key-phrase/full-coverage checks plus a duplicate-question check against every earlier batch. See `rounds/README.md` for the batch table and `docs/analysis/2026-12-25-1800-kms-qwen4-iterative-evaluation.md` (rounds 0–4) and `docs/analysis/2026-12-25-1900-kms-code-improvements.md` (round 5). No question-generation model was used for any of these batches.

## Code-level follow-up (2026-12-25)

The code-side comparison against bisheng/MOVO/graph knowledge products (documented in
`docs/analysis/2026-12-25-1900-kms-code-improvements.md`) landed three changes on the KMS side (followed by the FTS stopword and CJK window changes below):
`embedTextFor` now embeds up to **6000** body characters instead of 2000; `MMR` uses the rerank
score (not fusion) as its relevance term; and a cross-encoder rerank response covering fewer than
half of the requested candidates is rejected in favour of the deterministic composite.
`EMBED_TEXT_RECIPE_VERSION` is now 2. The baseline tables above predate this change (2000-char
embed input).

The code-change A/B used one more fresh batch, [rounds/nist-r5.questions.json](rounds/nist-r5.questions.json)
(30 questions: 20 local + 10 synthesis; 300 questions / 116 pages total across all files). On R5
the old-vs-new embedding retrieval top-5 was PageHit 0.833 → 0.900, GoldPageRecall 0.697 → 0.764,
AllGoldPages 0.567 → 0.633; qwen4 end-to-end was 0.833 / 0.883 (2 insufficient) → **0.867 / 0.917
(1 insufficient)**; MOVO hybrid on the same questions was 0.867 / 0.917. On the base 140,
old-vs-new embedding retrieval (champion config) was PageHit@5 0.936 → 0.943, GoldPageRecall
0.816 → 0.823, AllGoldPages 0.693 → 0.700, QuoteRecall 0.824 → 0.832. Existing indexes must be
rebuilt/re-embedded to use the new recipe; old vector packs are rejected by the version check.

Further same-day code: `buildFtsQuery` keeps the whole-query phrase but drops common English
function words from its per-term OR branches (shall/should/may/must/not stay), and adds up to 12
three-character windows for CJK runs. R6 (30 fresh questions) moved qwen4 from 0.900/0.900/2 to
**0.967/0.983/0** with the stopword filter; the base 140 moved from 0.850/0.907/3 to **0.857/0.911/2**.
R7 (30 fresh questions) showed top-20 context / 48000 chars ties top-10 / 24000 at 0.900/0.933/0
(no adoption); BM25 summary weighting was also not confirmed. The CJK windows have unit tests only
(no qwen4 A/B claim on the English set). Total question data: 360 unique questions, 117/129 pages.

## Why card-network PDFs are not vendored here

The credit-card corpus used for the initial MOVO-vs-KMS comparison is **not** committed as test data. Its source notices restrict copying or redistribution (Visa requires prior written authorization; American Express marks the regulations confidential/proprietary and prohibits disclosure or reproduction without prior written consent; Discover asserts copyright/trademark/proprietary notices; EMVCo marks EMV® as a registered trademark). The initial experiment remains documented in `docs/analysis/2026-12-25-1446-movo-vs-kms-index-evaluation.md`, with raw artifacts kept outside the repository.
