# Check Gates Must Not Hard-Validate Gitignored Runtime Artifacts

## Lesson

Check gates that read repo-local files as evidence (`check-doc-references.mjs`,
golden fixtures, state-file readers) must treat **gitignored runtime artifacts**
as absent-or-skippable, never as hard-required inputs. A fresh clone or a new
`git worktree` does not have them, so the gate fails for environmental reasons
even when the referenced documentation and code are fully consistent — the
failure looks like a broken reference but is really a missing disposable file.

Practice rule for gate authors and roadmap coordinators:

1. When a check resolves a path, verify it is tracked (or explicitly seeded)
   before treating "not found" as a violation; report skipped-ignored paths as
   part of a healthy result instead.
2. When a worktree-based roadmap starts, bootstrap any gitignored runtime files
   the gates read (create the empty disposable file) **before** the first
   `check:docs`-style gate run, or the first delivery snapshot fails for the
   wrong reason.
3. Do not "fix" this by committing the runtime artifact: it is disposable and
   machine-local by design; committing it recreates the second-source problem.

## Evidence

During `requirements-traceability-roadmap.md` execution (2026-12-25), the first
`npm run check:docs` in the fresh roadmap worktree
`../worktrees/nop-app-kms-requirements-traceability` failed because
`tools/knowledge-query/index-data/governance-feed-state.json` (gitignored,
machine-local) is read as a local doc-reference target. Creating the empty
disposable file in the worktree resolved it; the main checkout had the file
already, which is why the same gate had never failed there. Recorded in
`docs/logs/2026/12-25.md` (WI4 aggregate entry). Fix ownership: the check
script change belongs to a plan (the check is shared infrastructure), not to a
feature roadmap's payload.
