# Analysis Benchmark (`analysis-benchmark-v1`)

How to write a machine-checkable deep-question benchmark for a codebase analysis.

## Purpose

A prose question list can hide unanswerable or non-traceable questions. This schema makes each question declare **what evidence would answer it** and **how to replay the answer**, so a validator (and later a replay harness) can reject padding.

## Format

One JSON file per project benchmark:

```json
{
  "schema": "analysis-benchmark-v1",
  "project": "nop-app-erp",
  "sourceRecord": "docs/analysis/<dated record>.md",
  "questions": [
    {
      "id": "Q1",
      "question": "cross-module business question (>= 10 chars)",
      "evidence": ["O", "M", "R", "F"],
      "answerForm": "table: column | column | ...",
      "replay": "node -e \"...\"",
      "expect": ["34"]
    }
  ]
}
```

## Field rules

| Field | Rule |
| --- | --- |
| `schema` | exactly `analysis-benchmark-v1` |
| `project` | non-empty string |
| `sourceRecord` | optional non-empty pointer to the human-readable record |
| `questions[]` | non-empty; closed keys `id`, `question`, `evidence`, `answerForm`, `replay` |
| `id` | `Q<n>` optionally followed by one lowercase letter; unique |
| `question` | non-empty, at least 10 characters |
| `evidence` | at least **2 distinct** non-empty surface codes (e.g. `M` model, `O` orm, `R` runtime, `F` fsm, `X` consistency, `G` gap registry, `A` annotations, `K` knowledge objects) |
| `answerForm` | non-empty description of the acceptable answer shape (table columns, required split, etc.) |
| `replay` | non-empty command a replay harness can execute |
| `expect` | non-empty array of distinct strings that MUST appear in the replay output (the declared key numbers); the harness fails the question when one is missing |

## Validate

```bash
node tools/benchmark-check.mjs --benchmark <file.json> [--json]
```

Exit codes: `0` valid, `1` invalid (every error listed), `2` usage/IO error.

## Writing rules beyond validation

- Prefer questions that join **at least two** artifacts; a single-artifact lookup is not a deep question.
- `answerForm` must forbid prose-only answers and require counts with denominators.
- `replay` must be deterministic and read-only; it is the contract WI7's harness executes.
- If an answer is later retracted, keep the question and correct the answer record; never delete the history.
