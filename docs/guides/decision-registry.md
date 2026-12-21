# Decision Registry

How to record decisions so later sessions can find them.

## Purpose

A decision registry is an append-only record of rulings made during a long-running effort. It exists so that a later reader can answer "why is it like this?" without reading chat history, and so that a tool can check the record for drift.

## Canonical file

One registry per effort, under `docs/analysis/`:

```text
docs/analysis/YYYY-MM-DD-HHmm-<topic>-decision-registry.md
```

## Format

The file has three parts: a query section, a decision table, and a machine-readable copy.

```markdown
## 查询方式

- 按 id: `grep -n "D-02" <file>`
- 按状态: `grep -n "| decided |" <file>`
- JSON 副本见文末 `decisions-json`。

## 决策表

| id | 日期 | 议题 | 决策 | 状态 | 证据 | 备选（被否原因） | 查询词 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D-01 | 2026-01-01 | topic-slug | 一句话决策 | decided | path#section | 被否的备选（原因） | word1, word2 |

## decisions-json

```json
[
  {
    "id": "D-01",
    "date": "2026-01-01",
    "topic": "topic-slug",
    "decision": "canonical English copy",
    "status": "decided",
    "evidence": ["path#section"],
    "alternatives": ["rejected option (reason)"],
    "query": ["word1", "word2"]
  }
]
```
```

## Rules

- **Append-only.** Add new rows and JSON entries; never rewrite an old row. A decision that is replaced gets `status: superseded` and its `supersedes`/`superseded-by` relation is recorded in the new entry's `decision` text.
- **Statuses**: `decided`, `implemented`, `superseded`, `deferred`. `decided` = ruling made, not yet implemented; `implemented` = the code/docs landed.
- **Ids**: `D-<two or more digits>`, unique forever.
- **Two copies, one truth.** The table is the human summary, the JSON block is the canonical copy. Wording may differ; **id set and status must match exactly**.
- Evidence points at durable files (`path#section`), never at chat.

## Check and query

```bash
node tools/decision-registry.mjs --file <registry.md> --check
node tools/decision-registry.mjs --file <registry.md> --list
node tools/decision-registry.mjs --file <registry.md> --query <term>
```

`--check` fails when the id sets differ, an id is duplicated, a status differs between the two copies or is not one of the four, or a JSON entry misses a required field. `--query` matches id, topic, decision and query words case-insensitively.
