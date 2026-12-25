# NIST iterative evaluation rounds

Fresh hand-authored batches used for the qwen4/KMS iteration on top of the base
140-question set (`../nist-sp-800-63b-4.questions.json`).

| File | n | local | synthesis | used in |
| --- | ---: | ---: | ---: | --- |
| `nist-r1.questions.json` | 40 | 24 | 16 | round 1: vector weight 0.6 vs default |
| `nist-r2.questions.json` | 30 | 20 | 10 | round 2: top-10 context and adjacent-page expansion |
| `nist-r3.questions.json` | 30 | 20 | 10 | round 3: text 0.45 vs 0.40 refinement |
| `nist-r4.questions.json` | 30 | 20 | 10 | round 4: re-test of the 0.45 refinement |
| `nist-r5.questions.json` | 30 | 20 | 10 | round 5: code change A/B — embedding body 6000 vs 2000 |
| `nist-r6.questions.json` | 30 | 20 | 10 | round 6: FTS stopword-filtered term branches |
| `nist-r7.questions.json` | 30 | 20 | 10 | round 7: top-20 context / budget A/B |

The base 140 plus these 220 = **360 unique questions**, covering 117 of the 129
PDF pages. Every question has the same fields as the base file: `qid` (`R1-L001`
… `R4-S010`), `kind`, `doc_id`, `question`, `answer_key`, `key_phrases`,
`evidence_pages`, `evidence_quotes`.

The batches were written by the reviewing assistant directly from
`NIST.SP.800-63b-4.pdf`; no question-generation model was used. Each quote and
key phrase was checked to occur (whitespace-normalized, PDF hyphenation joined) on
one of the listed pages, every `local` has exactly one gold page, every
`synthesis` has two or more, and no synthesis question has all its key phrases on
any single evidence page. The base-plus-rounds check also rejects duplicate
question text.

Evaluation protocol, per-round scores, the accepted KMS configuration, and the
stop decision are recorded in
`docs/analysis/2026-12-25-1800-kms-qwen4-iterative-evaluation.md` (rounds 0–4) and
`docs/analysis/2026-12-25-1900-kms-code-improvements.md` (round 5 + code changes).
