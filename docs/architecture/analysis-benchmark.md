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

## Replay And Record

`tools/benchmark-verify.mjs` executes every question's `replay` with `bash -c` from the repository root (120 s timeout) and requires `exit=0` plus every `expect` token in stdout.

```bash
node tools/benchmark-verify.mjs --benchmark <file.json> [--only Q1,Q2] [--json] [--record _tmp/<record>.json]
```

`--record` writes a `benchmark-replay-v1` JSON record alongside the run:

```json
{
  "schema": "benchmark-replay-v1",
  "benchmark": "<repository-relative benchmark path>",
  "project": "<benchmark.project>",
  "questions": [
    {
      "id": "Q1",
      "command": "<exact replay command>",
      "ok": true,
      "errors": [],
      "exit": 0,
      "expect": [{ "token": "<declared token>", "found": true }],
      "stdout": "<full stdout, untruncated>",
      "stderr": ""
    }
  ]
}
```

- The record holds tool-side reproducible facts only, never AI answers; `--json` still prints the 400-character summary while the record keeps full stdout/stderr.
- The record path is guarded: the existing parent directory is resolved with `realpathSync` and the final path must stay under the repository's `_tmp/` directory. A path outside `_tmp/` exits 2 and writes nothing.
- The record is written only after the benchmark passes schema validation. A failing replay still writes the record (`ok: false` per question) and exits 1.

## Customization Question Benchmark

The erp customization benchmark (`docs/analysis/2026-12-23-0121-customization-question-benchmark.json`, source record `docs/analysis/2026-12-23-0121-customization-question-benchmark.md`) reuses `analysis-benchmark-v1`; categories live in the question prefix (`[需求归类]`, `[定制点定位]`, `[定制步骤]`, `[升级影响]`, `[完备性证明引用]`, `[负例]`) instead of a new schema version.

Customization surfaces used as evidence codes:

| Code | Surface | Artifact root |
| --- | --- | --- |
| `C` | config | `analyzed/erp-config/` (`config-keys.json`, `dictionaries.json`) |
| `S` | assembly | `analyzed/erp-assembly/` (`indexes.json`, `beans.json`, `tasks.json`, `actions.json`) |
| `K` | customization registry | `analyzed/erp-customization-registry/` (`registry.json`) |
| `M` | model | `analyzed/erp-model/` (`indexes.json`) |
| `O` | orm | `analyzed/erp-orm/` (`indexes.json`) |
| `F` | state-machine proofs | `analyzed/erp-orm/check-reports/` (`state-machine-proofs.json`) |
| `X` | model consistency | `analyzed/erp-model/` (`consistency-report.json`) |

- Depth rule: a question must join at least two artifacts; a single-artifact lookup or a pure count is not a deep question.
- Negative protocol: a negative question only uses a registry category whose recommended means is not `config` and whose alternatives contain no `config`. Its replay reads both the registry and the config-key list, prints `registry-rows`, `config-capable`, `config-key-hits`, `means`, and prints `NO-CONFIG-PATH` only when `config-capable=0 && config-key-hits=0`. `config-key-hits` is a name-pattern heuristic over config key names, not a proof about configuration semantics.

### Aggregate Questions And Re-Baselining

An aggregate question sums a checker-family report (`checkCounts` across every registered check, or a similar whole-report total). Adding a checker, widening its scope, or fixing a counter changes the aggregate even when nothing regressed: the question is then stale, not failed. Rule: run the question's replay first, then update the benchmark `expect` and BOTH companion records (`sourceRecord` and the AI answer record's `Tool`/`Evidence`/`Answer`) to the live values in the same change. Never copy old numbers, and never narrow the aggregate to the checks that happen to be green. Record the decision and why the drift is legitimate. The Q11 `mc-total`/`mc-errors` re-baseline after MC-06..09 is the first instance.

The customization Q&A skill (`.agents/skills/nop-customization-qa/SKILL.md`) is accepted against these gates: the benchmark drill plus `benchmark-verify` plus `check-answer-record`; AI narrative quality is not machine-scored.

## AI Answer Record

The AI answer record is a markdown companion to the replay record: one `### Q<n>` section per benchmark question carrying the interpretation that the harness must not store.

```markdown example
### Q4 负库存开关

Joins: C=`analyzed/erp-config/config-keys.json`, K=`analyzed/erp-customization-registry/registry.json`

Tool: `key=erp-inv.allow-negative-stock decl=ErpInvConstants.java:16`

Answer: 该开关由 ErpInvConstants 声明，registry 推荐 config 手段。

Evidence: `analyzed/erp-config/config-keys.json`, `analyzed/erp-customization-registry/registry.json`, `registry-means=config`
```

`tools/check-answer-record.mjs --answers <md> --replay <json> --benchmark <json>` checks coverage and traceability mechanically (exit `0` pass, `1` errors listed per question, `2` usage/IO):

- Sections are `^### (Q\d+)\b`; every benchmark question has exactly one section and no unknown id appears.
- The matching replay record must have `ok === true`, `exit === 0`, and every `expect[].found === true`.
- Each section has line-start `Tool:`, `Joins:`, `Answer:`, `Evidence:`. A negative question (benchmark question contains `[负例]`) also has `Verdict: config cannot absorb it → <means>`, and the means must equal the replay's `means=` value.
- `Joins:` has at least two `<code>=<path>` entries with distinct codes covering the question's `evidence` array; every path exists, appears in the record `command`, and appears in `Evidence:`.
- `Tool:` contains at least one expect token that the record found.
- `Evidence:` contains at least one existing repository-relative path and at least one expect token that appears in the record stdout.
- `Answer:` is non-empty and at least 20 characters.

## Writing rules beyond validation

- Prefer questions that join **at least two** artifacts; a single-artifact lookup is not a deep question.
- `answerForm` must forbid prose-only answers and require counts with denominators.
- `replay` must be deterministic and read-only; it is the contract WI7's harness executes.
- If an answer is later retracted, keep the question and correct the answer record; never delete the history.

## Change-Set Recall Benchmark (erp-change-impact E-8)

A `change-recall-calibration-v1` matrix (`tools/data/change-recall-calibration.json`) fixes the committed erp calibration triples: 15 triples, 3 per change pattern, each declaring `{id, pattern, primary, commit, totalFiles, counts, P, D, handEdit}`. Truth comes only from `git show --name-status --format=` over committed HEAD objects (`git cat-file -e` confirms commit existence), excluding `_dump/`, `target/`, `_tmp/`, `node_modules/`, `.git/`. One uniform path classifier partitions every file into mutually exclusive `P` (authoritative ORM model `^model/app-erp-[a-z-]+\.orm\.xml$`), `D` (`/_gen/`, `.xmeta`, `.i18n.yaml`, `/_templates/*.json`, `/orm/_app.orm.xml`, `deploy/sql/{mysql,oracle,postgresql}/_create_*.sql`), and `handEdit` (all remaining files); A/M/D status is preserved per file and no per-commit exception is permitted.

`tools/change-recall-benchmark.mjs` is the read-only scorer: `--matrix <json> --patterns <dir> --predictor tools/change-plan.mjs --erp <root> [--replay Q<n>] [--format json|text]`. Prediction calls `change-plan.mjs` with only `--pattern` and `--entity`/`--key` (never `--calibration`, never a commit filename), and absorbs the predictor's `exit 1` on sub-100% D recall. Scoring reports separate denominators and never merges them into one pass rate:

| Metric | Definition |
| --- | --- |
| `dRecall` | `\|predictedD ∩ truthD\| / \|truthD\|`; `truthD=0` is `n/a`, never 100% |
| `handEditRecall` | `\|(predictedP ∪ predictedD) ∩ truthHandEdit\| / \|truthHandEdit\|` |
| `handEditResidual` | `truthHandEdit \ (predictedP ∪ predictedD)`: files requiring human/AI code reading |
| `falsePositives` | `(predictedP ∪ predictedD) \ (truthP ∪ truthD)`, attributed by pattern `attribution` rules |
| `handSyncedSqlRecall` | reported separately from codegen-derived `D` |
| `missedD` | `truthD \ predictedD`, listed verbatim even when `dRecall < 100%` |

`--replay Q<n>` reads the `analysis-benchmark-v1` benchmark file, prints a deterministic per-commit and per-pattern summary, and always exits 0 on measured ratios (including `<100%` D recall); `unresolved` is reported honestly with exit 0, and only usage/IO errors exit 2. The companion benchmark `docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json` and answer record `docs/analysis/2026-12-27-1145-change-set-recall-benchmark-answers.md` use evidence codes `P` (`tools/data/change-patterns/`), `C` (`tools/data/change-recall-calibration.json`), `T` (`tools/change-plan.mjs`), `E` (`tools/change-recall-benchmark.mjs`) on every question. Re-baselining follows the aggregate-question rule above: matrix, pattern, or `expect` changes require regenerating the replay record and updating benchmark, answer record, and this record in one change.

### `heuristic → measured` Upgrade Evidence

Pattern `epistemic` stays `heuristic`; this section records the calibration evidence for a later independent ruling, never auto-promotes a pattern.

| Pattern | 3-commit `dRecall` | `handEditRecall` | Upgrade judgment |
| --- | --- | --- | --- |
| `add-persisted-field` | 21/30 = 70% (7/10 each) | 6/37 = 16% | **Not yet**: codegen core is rule-calibratable (WI6 commit-snapshot check reaches 9/9 derived), but 3 hand-synced SQL files are missed by the `{module}`-rooted `pathTemplate` and Input/OutputBean needs an explicit hand-edit classification; fix path rules and re-run before proposing `measured` |
| `add-state-transition-policy` | 0/2 = 0% (two commits `n/a`, truth D=0) | 0/412 = 0% | **No**: `D` is `regenerate: conditional` with no deterministic path template; misses `_app.orm.xml` / `_erp-mfg.i18n.yaml`; state-machine/BizModel/Processor/`/_cases` hand edits stay semantic |
| `add-action-processor` | 0/2 = 0% (two commits `n/a`) | 0/55 = 0% | **No**: `D` is conditional `auth-label` only; `P` yields `analyzed/*` face references; behavior locations (Processor, xbiz `<source>`, permissions, tests) require code reading |
| `override-delta-bean` | 0/0 = `n/a` (all three truth D=0) | 0/30 = 0% | **No**: no derived file family in these commits; delta layer override is VFS/IoC semantics (delta beans xml, subclass, hand view, `application.yaml`) |
| `add-config-key-switch` | 0/0 = `n/a` (all three truth D=0) | 0/25 = 0% | **No**: no derived file family in these commits; `P` emits only the `analyzed/erp-config/config-keys.json` face path instead of ERP declaration/consumer paths; key use points remain semantic |

The calibrated surface is the rule-driven codegen `D` family of `add-persisted-field` plus its authoritative ORM `P` (1/1); the uncalibratable surface is the 553-file hand-edit residual (361 `/_cases` rows plus Processor, BizModel, state-machine, Constants/Errors, hand-written view/delta XML, SQL-sync and test files). Escalation requires an independent ruling and a separate pattern-contract change followed by WI6 `change-plan-recall` re-verification.

### WI10 Measured Truth Pointers (erp-change-impact E-10)

`tools/model-surface-report.mjs` regenerates the deterministic E-10 truth reports without touching the WI8 matrix, pattern library, or predictor: `tools/data/derived-family-report.json` (368 entities × 9 codegen slots on committed ERP HEAD `c889aab2f`: 353 complete / 15 incomplete with 30 missing `InputBean`/`OutputBean` slots due to the `erp-ct` vs `contract` path mismatch; 3282/3312 present), `tools/data/shadow-entities-report.json` (113 `notGenCode="true"` `shadow-of` edges → 23 targets, `unresolved=0`, each with `主实体字段 − 影子列`), and `tools/data/layout-override-report.json` (241 `<layout x:override="replace">` missing-prop findings, 241/242 delta attributed to `ErpMdMaterialCategory.view.xml:71,87` `<table>`). These are measured structural facts (`epistemic: measured`) that explain part of the WI8 `missedD`/residual boundary — particularly codegen DTO path drift, `shadow-copy` non-propagation, and `layout-replace` conditional visibility — while leaving the WI8 benchmark numbers unchanged; any future re-baselining still follows the aggregate-question rule above.

## P/D/F/V Recall Benchmark

- `pdfv-recall-v1` 报告顶层封闭键 `{schema, runId, predictor, truthSource, cases, summary}`；`runId = pvr- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`predictor` 为 `tools/unified-change-plan.mjs` 路径与 `unified-change-plan-v1` runId 集合；`truthSource` 为 ERP 仓 committed HEAD `git show --name-status --format=` 读取口径与提交号列表。
- `cases[]` 每项封闭键 `{commit, pattern, entity, P, D, F, V, unverified}`：`P/D/F/V` 各为 `{truthCount, predictedCount, hitCount, missed[], falsePositives[], recall, precision}`（分母为 0 时 `recall/precision = null`，禁止粉饰 100%；`recall = hitCount/truthCount`，`precision = hitCount/predictedCount`，按集合路径字符串精确匹配，逐条附命中/漏报/误报路径）；`unverified` 为 `{count, reasons[]}`。
- `summary` 封闭键 `{commits, macroRecall, microRecall, macroPrecision, microPrecision, dRecallByPattern, handEditResidual, honestLowScore}`；`honestLowScore: true` 当任一召回 < 1 或残差 > 0 时必须为真，禁止标 `measured` 完备性；`handEditResidual` 逐条列出 P 真值中未被预测器命中的手改文件与归因（`_cases`/Processor/BizModel/状态机/Constants 等）。
- CLI `node tools/pdfv-recall-benchmark.mjs --matrix tools/data/change-recall-calibration.json --predictor tools/unified-change-plan.mjs --erp /Volumes/data2/app/nop-app-erp [--only <commit>] [--strict] [--out <path>]`：usage/缺矩阵/缺 predictor/封闭键错/git 读失败/`--out` 写 `analyzed/` exit 2；`--strict` 且 truth 为空或以工具自报数字缺明细 exit 1；正常 exit 0。
