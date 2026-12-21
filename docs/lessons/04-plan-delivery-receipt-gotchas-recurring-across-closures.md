# Plan Delivery Receipt Gotchas That Recur Across Closures

## Lesson

Three coordinator-side delivery mistakes recurred across plan closures in the
nop-platform-knowledge-governance roadmap (15 plans, every one hit by at least one of
them). They are mechanical, cheap to prevent, and every recurrence cost a full audit
round. Bake them into the dispatch prompt and the pre-snapshot checklist:

1. **`## Execution` must exist and parse.** `consumer-ledger.mjs` requires a
   pre-written `- Executor: <sessionId>` section with exactly one Executor line
   (two `- Executor:` lines fail the grammar). Add it BEFORE dispatching the
   executor, keep the grammar to one line, and record resumptions/coordinator
   completions in the surrounding prose, not extra Executor lines.
2. **The accepted closure line needs `payload=<hash>` with an equals sign.**
   Auditors keep writing "payload <hash>" (space); `deliver()` string-matches
   `payload=` and rejects. Same for resumptions: after ANY post-snapshot plan edit,
   `sed` the placeholder into the four digest-exempt lines only — never a global
   `payload` substitution, which also rewrites the proof line's `- payload <hash>`
   prefix and the rejected-receipt history.
3. **`test-results/scenarios-latest.json` regenerates on every knowledge-query test
   run** and is outside every payload path, so whole-file ownership fails until it
   is `git checkout`-restored. Restore it after EVERY suite run — coordinator's and
   auditor's alike — and before any snapshot.

## Evidence

Across the 15-plan roadmap: WI1/WI4/WI9 rejected for Execution-section issues; WI8 and
WI14 delivery blocked on the space-instead-of-equals payload token; WI4 additionally
on a stale `base=` recorded before an earlier merge-back; WI1/WI4/WI8/WI10/WI12 all
hit the scenarios-artifact ownership failure at least once; WI12's `sed`-inserted
Execution section collapsed onto one line (BSD sed multi-line inserts are fragile —
prefer the Edit tool).

## Practice

- Dispatch prompt template includes the pre-written Execution section requirement.
- Coordinator checklist before `--commit`: `## Execution` parses; accepted line has
  `payload=<hash> ownership=whole-files`; proof line `base=` equals the HEAD the hash
  was computed at; `git status` shows only declared paths; scenarios artifact restored.
- Substitutions into receipt lines use targeted per-line edits (Edit tool), never
  global sed over the file.

Recurrences in the nop-platform-proof-completion roadmap (14 plans, same three classes plus two new mechanical variants — bake these into the same checklist):

4. **Section headings must stay bare.** Executor-added suffixes on `## Verification（…）` and an illegal `## Phase 0` name both broke `consumer-ledger.mjs` section matching — receipt lines in a renamed section silently stop counting. Keep ledger headings exactly `## Verification` / `## Phase <n>`.
5. **The `- Executor:` line is a strict single-token line.** Trailing annotations (dates, HEAD notes, caveats) turn `executor` into null and block delivery; put them on a following prose line. (Recurred 3×.)
6. **Claimed revisions must be diff-checked before reporting.** Two review rounds in a row the coordinator "adopted" suggested edits that were not in the file (wrong replace target, double bullet introduced). Self-verify `grep` the diff after every claimed revision batch, before messaging the reviewer.
