---
name: wiki
description: Operate the wiki generation pipeline for nop-app-kms — plan, generate, check, verify evidence, then publish evidence-grounded wiki pages. Use when compiling a corpus or repo into wiki pages, re-checking a generated wiki, or promoting reviewed drafts. The generator never decides what is published: humans rule, tools execute.
---

# Wiki Generation Operation

Compile an analyzed corpus or a pinned git repo into navigable, evidence-grounded wiki pages, then gate and publish them. This skill is procedural only: it tells the agent which operator CLI verbs to run and where authority lives. Artifact contracts, trust states, and evidence semantics belong to `docs/design/wiki-generation-design.md` and `docs/skills/common/evidence-matching.md` — do not restate them here.

## Trigger

Use when asked to:

- turn an analyzed corpus or a source repo into wiki pages (`plan`, `generate`);
- re-check, verify evidence for, or publish an existing wiki (`check`, `verify-evidence`, `publish`).

These verbs are operator CLI only. No canonical operation, MCP tool, or agent API triggers generation, checking, or publication.

## Hard Boundaries (read before any command)

- Generated pages are never hand-edited. Never edit `pages/*.md` or `under_review/**` by hand; human contributions live in `overrides/` and merge only at publish time.
- Drafts land in `under_review/`. Only drafts that carry a human ruling may be published.
- A human ruling is required before publish. Never infer, fabricate, or shortcut one; if no ruling exists, stop and route to `decisions/`. Ruling tokens and trust semantics are defined in the design doc.
- Endpoint config and credentials are operator-owned. Never provision, guess, or probe a live model endpoint, and never read or print secrets. Selecting `--provider llm` requires an operator-provided config; a config error is a hard refusal, not something to work around.
- Stop conditions route to `workitems/` or `decisions/` with no silent retry. Never lower a gate's severity to force a green result.

## Step Sequence

Run commands from the repo root. `<wiki>` is the target's wiki directory (`<corpusRoot>/wiki/<target>/`).

1. **Plan** — confirm the source shape first:
   `node tools/wiki-gen/cli.mjs plan --source <corpus|repo> --root <dir> --wiki <dir> --confirm-shape`
   Match `<source>` to the detected shape; a mismatch is a hard refusal. This locks the page set and writes `PLAN.yaml` and `wiki-state.yaml`.

2. **Generate drafts**:
   `node tools/wiki-gen/cli.mjs generate --wiki <dir> [--provider llm --config <path>]`
   Default is deterministic/offline. Use `--provider llm --config <path>` only when an operator has supplied the config. Output is drafts in `under_review/`, never published pages.

3. **Check structure and trust**:
   `node tools/wiki-gen/cli.mjs check --wiki <dir>`

4. **Verify evidence**:
   `node tools/wiki-gen/cli.mjs verify-evidence --wiki <dir> [--repo <dir>]`
   Pass `--repo <dir>` for repo-sourced wikis.

5. **Human ruling** (not an agent step):
   A human reviews drafts in `under_review/` and records a ruling under `decisions/`. The agent must not write rulings, publish unruled drafts, or hand-edit generated pages. If a ruling is missing, stop and route to `decisions/`.

6. **Publish** — only after the human ruling and a clean gate:
   `node tools/wiki-gen/cli.mjs publish --wiki <dir> --library <id>`
   Trust promotion and override merge are deterministic.

## Stop Conditions (route, never retry silently)

- **Gate exit 2**: the deterministic gate failed. Record the ordered rework queue under `workitems/` and stop; do not re-run `generate` hoping for a different result.
- **Stale claim without ruling**: a stale or invalidated claim has no `decisions/` ruling. Route to `decisions/` and stop; publishing is blocked until a human rules.
- **Unresolved evidence**: an anchor is `missing | changed | unverified`, or a remote link cannot resolve. Record it under `workitems/` and stop; never fabricate an anchor or silently drop the claim.

In every case: write the workitem or decision entry, report the blocker, and wait. Never retry in a loop, never claim success without a real exit 0, and never bypass the gate.
