# Mermaid Parser Evaluation (WI14)

Date: 2026-12-23
Scope: the M2-WI14 parser decision for Mermaid synthesis in `tools/ingest-pipeline/`. This is an investigation record, not an architecture contract; the runtime contract lands in `tools/ingest-pipeline/src/core/mermaid.mjs` and `docs/architecture/ingest-pipeline.md` (§S4 Image Triage).

Environment: Node 25.3.0, pnpm 10.28.2, macOS (darwin-arm64). Every install and parse ran in scratch directories outside the repository (`/tmp/mermaid-eval` for `mermaid`, `/tmp/mermaid-eval-parser` for `@mermaid-js/parser`); nothing from the evaluation is committed except the selected dependency (`mermaid@13.0.0`) in `tools/ingest-pipeline/package.json` and the lock.

## Acceptance Criteria

The plan requires a parser that:

1. Is permissively licensed (read from the installed `package.json`).
2. Runs on Node 25 without a browser DOM.
3. Validates **all six** required diagram types: `flowchart`, `sequenceDiagram`, `classDiagram`, `erDiagram`, `stateDiagram-v2`, `mindmap`.
4. Actually parses: a body-level invalid sample (valid first line, broken body) is rejected for every type, so a permissive structural validator cannot pass as a parser.
5. Has a recorded dependency count and Node engine range.

## Candidate Metadata

| Candidate | Version | License | Runtime deps (direct/transitive) | Node engine | Node 25 result |
| --- | --- | --- | --- | --- | --- |
| `mermaid` | 13.0.0 | MIT | 37/38 | `>=20` | runs DOM-free |
| `@mermaid-js/parser` | 2.0.1 | MIT | 1/2 (`@chevrotain/types`) | `>=22.12.0` | runs |

`mermaid-parser` was never a candidate: it is GPL-3.0.

## Per-Type Support Matrix

Valid sample = one minimal diagram of the type on its first line. Invalid sample = the same first line with a broken body.

| Required type | `mermaid@13.0.0` valid | `mermaid@13.0.0` body-level invalid | Error line | `@mermaid-js/parser@2.0.1` |
| --- | --- | --- | --- | --- |
| `flowchart` | parsed | rejected: `Expected a node id, got the end of the text.` | 3 | `Unknown diagram type: flowchart` |
| `sequenceDiagram` | parsed | rejected: `Expected a participant id, got \`: missing target\`` | 3 | `Unknown diagram type: sequenceDiagram` |
| `classDiagram` | parsed | rejected: `Expected a class name, got a line break.` | 5 | `Unknown diagram type: classDiagram` |
| `erDiagram` | parsed | rejected: `Expected an entity name, got \`:\`` | 3 | `Unknown diagram type: erDiagram` |
| `stateDiagram-v2` | parsed | rejected: `Expected a state such as \`A\` or \`[*]\`, got \`: broken\`` | 3 | `Unknown diagram type: stateDiagram-v2` |
| `mindmap` | parsed | rejected: `Unclosed shape: the \`[\` has no closing \`]\`.` | 3 | `Unknown diagram type: mindmap` |

Result: `mermaid` 6/6 types, each with a constructible body-level invalid sample; `@mermaid-js/parser` 0/6 types (its parsed languages are `info`, `packet`, `pie`, `treeView`, `architecture`, `gitGraph`, `eventmodeling`, `radar`, `railroad` variants, `treemap`, `wardley` and `cynefin`).

The invalid samples also prove the parser is not a structural validator: it rejects a document whose first line is a legal type keyword, and the error object carries `line`/`column` (the reported line above is the parser's own `line`).

## Commands And Results

Scratch install and probe for `mermaid`:

```bash
mkdir -p /tmp/mermaid-eval && cd /tmp/mermaid-eval
printf '{"name":"mermaid-eval","private":true,"version":"0.0.0"}\n' > package.json
pnpm add mermaid@13.0.0 --save-exact   # Packages: +38
node probe.mjs          # six valid samples
node probe-invalid.mjs  # six body-level invalid samples
node probe-lines.mjs    # error line/column per type
```

`probe.mjs` (valid samples) printed `OK` for all six types with `diagramType` values `flowchart-v2`, `sequence`, `classDiagram`, `er`, `stateDiagram`, `mindmap`. `probe-invalid.mjs` printed `REJECTED` for all six; `probe-lines.mjs` recorded the error lines in the matrix above.

Scratch install and probe for `@mermaid-js/parser`:

```bash
mkdir -p /tmp/mermaid-eval-parser && cd /tmp/mermaid-eval-parser
printf '{"name":"mermaid-parser-eval","private":true,"version":"0.0.0"}\n' > package.json
pnpm add @mermaid-js/parser@2.0.1 --save-exact   # Packages: +2
node probe.mjs   # parse(type, code) for the six required types
```

All six calls rejected with `Error: Unknown diagram type: <type>`; the package exports no parser for the six required types.

## Decision

Select `mermaid@13.0.0` (exact pin) and add it as the single new dependency of `tools/ingest-pipeline`.

- `mermaid.parse(code)` is the validator: it takes the code only (no diagram-type argument), is async, and works in Node 25 without a DOM.
- `@mermaid-js/parser@2.0.1` is rejected: it cannot validate any of the six required types, so it cannot satisfy the work item even though it is the smaller dependency.
- The closed type set and aliases are enforced by `mermaid.mjs` before parsing (`graph -> flowchart`, `stateDiagram -> stateDiagram-v2`); `mermaid.parse` alone would also accept diagram types outside the required six (`gantt` was observed to parse).

## Residual Risks

- `mermaid@13.0.0` is the heavier dependency (37 direct dependencies, ~37 MB installed). This is accepted because it is the only evaluated candidate that validates the required types.
- `mermaid.parse` accepts more diagram types than the closed set, so the closed-set check must stay the first step of `validateMermaid` and is tested separately.
- `mermaid.parse` is asynchronous; `validateMermaid` therefore returns a promise and every caller awaits it.
