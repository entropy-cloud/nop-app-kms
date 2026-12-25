# Model Check Ingestion Contract (M-K6)

## Purpose

Defines how nop-model check-tool output enters the KMS knowledge-object store as
`model-check-result` / `derived-knowledge` objects, and how the query face retrieves them.
Three input formats are in scope:

1. **check-report projection** — the machine-readable `--report` JSON channel of the
   nop-app-erp state-machine proof tool (`tools/check-state-machine-proofs.mjs --report
   <path>`). Semantic authority for the four proof verdicts is `docs/design/fsm-proof-toolchain.md`
   §8 (`check-report-v1`); that document lives on this repo and is the mapping's reference
   — this contract maps the tool's ACTUAL JSON projection, which is a subset of the §8
   schema, not §8 verbatim.
2. **MC findings** — the cross-consistency report the KMS analyzer produces over the two
   ingested model packages (committed copy: `docs/reports/model-knowledge-ingestion/consistency-report.json`; data-plane original analyzed/erp-model/consistency-report.json, produced by
   `tools/check-model-consistency.mjs`): `{check, severity(error|warn|info), code, message,
   backlinks:[{file, entity, field, surface?, layer?}]}` per finding, inside a keyed
   `findings` container (`{MC-01: [...], ..., MC-09: [...]}`).
3. **knowledge-report-v1 entries** — the four-channel envelope of
   `docs/design/knowledge-surface-epistemics.md` §4 (`checks`/`facts`/`signals`/
   `judgments` with their `epistemic` class), ingested as `derived-knowledge` objects
   (see "knowledge-report ingestion" below).

nop-app-erp is consumed read-only. Its reports land in this repo's gitignored runtime area
(`analyzed/erp-orm/check-reports/`); the KMS ingests the files, never the erp repo.

Epistemic classification of ingested objects is owned by
`docs/design/knowledge-surface-epistemics.md`; this contract owns the projection into
`model-check-result` objects, not the category of what is projected.

## Input projection shapes

check-report `--report` JSON (actual projection, deterministic, no timestamps):

```json
{
  "_generated": "<marker string>",
  "models": [
    { "file": "state-machines/x.fsm.xml", "bean": "x", "states": 6, "transitions": 8,
      "checks": [ { "id": "...", "label": "...", "status": "PASS", "detail": "..." } ] }
  ],
  "summary": { "pass": 787, "fail": 64, "na": 213, "vacuous": 6 }
}
```

Projection limits registered honestly (not worked around):

- Field name is `status` (not §8's `verdict`); `approx` / `polarity` / `witness` are absent.
- `detail` collapses the §8 verdict evidence; for `NOT-APPLICABLE` the §8 reason does not
  survive into the JSON projection, so the NOT-APPLICABLE reason is treated as LOST in the
  projection and no KMS field ever invents one.
- Tool exit code 1 with FAIL present is the tool's expected baseline; the report artifact
  is the ingestion input and the tool exit code is not a KMS gate.

MC findings JSON (committed copy `docs/reports/model-knowledge-ingestion/consistency-report.json`; data-plane original analyzed/erp-model/consistency-report.json): top-level metadata
(`tool`, `ingestsWith`, `generatedAt`, `modelPackage`, `ormPackage`, `checksRequested`,
`coverage`, `checkCounts`) is report-level and ignored for object identity; the `findings`
container is the unit of ingestion. It is a JSON **object keyed by check id**
(`MC-01`..`MC-09`), not a flat list — each value is that check's finding rows. A flat
`findings` list with the same row shape is accepted as a compatible extension.

## Object mapping

One knowledge object per check result / finding; type `model-check-result` in the WI1
envelope (`tools/knowledge-query/src/knowledge-objects.ts`). Judgment-level fields (status,
detail, check id, model) and report-level fields (report path, generation markers, summary
tallies) are separated: judgment-level content goes into identity + body, report-level
metadata goes only into the ingest CLI's stdout envelope — never into the object.

| Object field | check-report source | MC findings source |
| --- | --- | --- |
| `title` | `<bean> :: <check id>` | `<entity \| check> :: <check>/<code>` |
| `provenance.producer` | tool name (`--tool`, default `nop-app-erp:check-state-machine-proofs`) | tool name (`--mc-tool`, default `kms:check-model-consistency`) |
| `provenance.sourcePath` | stable logical id `check-report:<tool>` (NOT the runtime report path — that path must not leak into identity) | stable logical id `mc-findings:<tool>` |
| `provenance.contentHash` | `checkResultContentHash` (below) | same function |
| `body` | stable body lines (below) | stable body lines (below) |
| `anchors` | one `vfs:<model file>` (`resource-path`, `exact`) | one `vfs:<backlink file>` per finding backlink (`resource-path`, `exact`) |

Body line convention (parsed by the query face; stable content only):

```text
model check <model> :: <checkId>
tool: <tool>
model: <bean | entity-or-check>
status: <status>
source-format: check-report | mc-findings
model-file: <file>            (check-report only)
states: <n>                   (check-report only)
transitions: <n>              (check-report only)
code: <code>                  (mc-findings only)
backlink: vfs:<file> # entity=<entity>[; field=<field>][; surface=<surface>][; layer=<layer>]

<detail | message>
```

### Adaptation: backlink qualifiers live on body lines

The WI1 `ObjectAnchor` struct has no entity/field slots (design §2.3 defines
`kind`/`ref`/`graphFingerprint`/`confidence` only), so an MC backlink's qualifiers
(`entity`, `field`, and the optional `surface` / `layer` context the analyzer emits) are
carried on a deterministic `backlink:` body line, one per backlink, in the meta block
before the blank separator. Backlink `file` values are nop-app-erp-repo-relative paths and
map verbatim to `vfs:<file>` anchor refs; the same qualifier text participates in the
identity hash, so a qualifier change is a real content change and mints a new object id.
This is the same body-line convention the query face already parses for tool/model/status.

## Honest status semantics

`status` is a closed union that keeps each input's native scale — severities are never
folded into proof verdicts and vice versa:

- check-report: `PASS | FAIL | NOT-APPLICABLE | VACUOUS-BY-CONSTRUCTION` (§8 four-state,
  verbatim; `VACUOUS-BY-CONSTRUCTION` is never collapsed to `PASS`).
- MC findings: `error | warn | info` (the main analyzer's native severity scale, verbatim; `info` added additively by mk5c 2026-12-21 — demoted legal-pattern findings carry no judgment weight). This
  is deliberately NOT the worktree M-K4 scale (`gap|warning|info`); the two scales are
  different native dimensions and neither folds into the other.

All statuses are ingested — FAIL checks and error/warn findings enter the index as-is; the
KMS does not beautify, re-judge, or drop unfavorable results. Judgment correctness belongs
to the producing toolchain.

## Identity and dedup

Aligned with the audit-mk5 P1 lesson: the object identity hash (`checkResultContentHash`,
`mkr-v1`) is derived from CHECK CONTENT ONLY — `tool`, `source-format`, `model`, `check id`
(+ MC `code`), `status`, `detail`, model file, state/transition counts (MC: backlink files
and their entity/field/surface/layer qualifiers). Report-level fields (`_generated` marker,
report file path, `generatedAt`, summary tallies, coverage counters) are deliberately
excluded, so re-running a tool whose report carries run metadata does not mint duplicate
objects; the WI1 `put()` dedup collapses unchanged results on re-ingest. A real content
change (status, detail, model structure) legitimately mints a new object version under a
new id.

## erp-side compatibility

An erp-side consistency tool that emits a findings artifact with the row shape above
(`check, severity, code, message, backlinks`) ingests through the `--findings` channel
unchanged; an erp-side proof-family tool that emits a `--report` JSON with the projection
above (models → checks → `{id, status, detail}`) ingests through the `--report` channel
with a `--tool` name of its own. No KMS change is required for either; deviation from
these shapes is a new contract, not a compatible extension.

## knowledge-report ingestion

`knowledge-report-v1` reports are ingested as knowledge objects of type
`derived-knowledge` by `tools/knowledge-query/src/ingest-knowledge-report.ts`; the
projection lives in `tools/knowledge-query/src/knowledge-report.ts`.

- **Input**: one or more v1 JSON documents (`--report <file[,file...]>` and/or positional
  files). Every entry of all four channels is ingested: `checks` (`proved`), `facts`
  (`measured`), `signals` (`heuristic`), `judgments` (`judged`). The `epistemic` class is
  object content and is never rewritten, dropped, or folded into another field
  (`docs/design/knowledge-surface-epistemics.md` §5).
- **Two-stage validation**: a document is accepted only when `schema` is
  `knowledge-report-v1`, all four channels are arrays, and `summary` is present; a
  failure exits 1 before any object is written. Entries are then re-validated against a
  defensive subset (per-channel required fields, `epistemic` in the closed class set and
  equal to the channel class). An invalid entry is reported in the envelope's `skipped`
  list with file/channel/id/reason and never aborts the run. The subset is not the full
  §4.4 validation owned by `tools/knowledge-report.mjs`.
- **Object**: `type: derived-knowledge`, `status: accepted`. Title is
  `checks :: <id> :: <subject>`, `<channel> :: <kind> :: <subject>` for facts/signals,
  or `judgments :: <question> :: <actor>`.
- **Exact reference tokens (T5)** (contract authority:
  `docs/design/requirements-traceability-design.md` §6.1): after every successful put —
  on the created AND the deduped path — the ingest derives references from the entry's
  reference fields (`check.subject`/`fact.subject`/`signal.subject`,
  `fact.derivedFrom[]`, `judgment.inputs[]`, `signal.suggests[]`). A token is recognized
  only when the WHOLE field string (or array element) exactly matches one of the closed
  set `requirement:<logicalKey>`, `ko_<32hex>`, `nop-code:<symbolId>`, `vfs:<path>` — no
  free-text parsing, no trim, no case folding; any other string (including other anchor
  schemes such as `artifact:...`) is ordinary content and is ignored. Field → result
  mapping: `subject`/`suggests` requirement tokens → `cites` links (`requirement:` reuses
  the T1 version resolver); `derivedFrom`/`inputs` requirement tokens → `derived-from`
  links; `ko_<32hex>` tokens of existing requirement objects → the same links by object
  id; `nop-code:` tokens → anchors `kind=code-symbol, confidence=heuristic`; `vfs:`
  tokens → anchors `kind=resource-path, confidence=heuristic`. A token that fails to
  resolve writes NO link and NO anchor — it only records an `unresolvedRefs` entry
  `{field, token, reason: not-found | no-accepted-version | logical-key-conflict |
  wrong-target-type, candidates?}` (candidates = conflicting object ids, UTF-8 sorted;
  rows sorted by `(field, token, reason)`), persisted in the
  `knowledge_object_unresolved_refs` table (unique key `(object_id, field, token)`,
  attached metadata outside `canonicalIdentity`); `unresolvedLinks` is never written for
  a failed token and resolution failure never fails the ingest. Because derivation also
  re-runs on the deduped path, re-ingesting a report after the referenced requirement
  lands clears the stale unresolvedRefs rows and attaches the now-resolvable
  links/anchors idempotently (links/anchors go through the `addLink`/`addAnchor`
  attach paths and never change the object id).
- **Body line convention** (stable, parsed by the query face):

  ```text
  epistemic: "<class>"            # the entry's class, verbatim
  channel: "<channel>"            # checks | facts | signals | judgments
  source-format: "knowledge-report-v1"
  <field>: <JSON value>           # channel fields in §4.2 declaration order
  ```

  The single encoding rule is `<key>: <JSON.stringify(value)>`: the query face splits on
  the first `: ` and parses the remainder, so commas, colons and newlines inside free
  text round-trip losslessly. Set-typed fields (`derivedFrom`, `inputs`, `suggests`) are
  deduped and sorted (UTF-8 byte order) before encoding; every other array
  (`assumptions`, arrays inside a fact `value`) keeps its declared order and duplicates
  because order may be the measurement itself. Absent optional fields are omitted, never
  written as placeholders.
- **Identity and dedup**: `provenance.sourcePath` is the logical id
  `knowledge-report:<domain>` (the `--domain` flag overrides the report's own `domain`),
  and `provenance.contentHash` is the sha256 of the canonical JSON of the entry (object
  keys sorted, no whitespace; not the full §4.3 `canonicalJson`). `provenance.capturedAt`
  is injected (clock or `--captured-at`) and is excluded from the WI1 identity string, so
  re-ingesting unchanged reports mints zero objects and a real entry change mints a new
  one. `provenance.producer` defaults to `kms:knowledge-report-ingest`.
- **Exit codes**: 0 clean run (an empty report is an honest pass), 1 usage/config error
  (missing file, unreadable JSON, non-v1 report, store failure) with
  `[ingest-knowledge-report] <message>` on stderr.

## Query face

`KnowledgeQueryApi__modelChecks` (canonical `/r/`), `GET /v1/model/checks` (adapter), and
the MCP `model_checks` tool read the knowledge-object store — never the FTS index — with
flat optional filters `tool`, `status`, `model` (state-machine bean or MC entity). Statuses
the store does not hold, tools not ingested, and absent stores are honest empty envelopes
(`checks: []`, `total: 0`) with the per-status `counts` of the filtered set, never errors.
An unknown `status` value is not an error either — it filters to the empty set; there is
no enum gate at query time because the union is deliberately open-ended per tool family.
