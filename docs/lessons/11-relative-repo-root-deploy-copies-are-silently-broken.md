# Lesson 11 — Relative repo-root deploy copies are silently broken

## Pattern

A package that computes its repo root **relatively** (`REPO_ROOT = PACKAGE_ROOT/../..`, or
`script_dir/../../..` in launch scripts) cannot be "deployed" by copying it to an install
area: the copy resolves the repo root to the install parent, every relative config value
and child-process cwd silently points at the wrong tree, and the service still starts —
the breakage only shows when a job runs. Observed live with `tools/pdf-pipeline`
(`src/config.mjs` `REPO_ROOT`, `deploy/run-pdf-pipeline.sh`, workers running child
processes with `cwd: REPO_ROOT`) during the nop-dist consolidation
(`docs/plans/standalone/2026-12-26-2010-nop-dist-install-area-plan.md`).

## Rule

Before staging any package into an install area, read its root/config resolution first and
pick the deploy contract from evidence, not hope:

- If the package derives its repo root relatively and child processes depend on it:
  deploy as a **symlink** to the repo package (root stays valid), or pass an **explicit
  root override** if the entrypoint accepts one (e.g. knowledge-query's `--root`).
- A bare `cp -R` is only a valid deploy when every runtime path is either package-relative
  or explicitly overridden.
- Syntax checks (`node --check`, `bash -n`) do **not** prove a staged package is viable;
  pair them with a contract assertion (symlink target, root override present in the
  wrapper).

## Corollary — pack manifests stage source; install areas hold runtime data

`pnpm pack:dist` (plan `2026-12-26-2040-kq-pnpm-pack-dist-plan`) exposed the sibling rule:
a pack artifact contains **source + freshly installed deps only** — runtime data the
service generates or accumulates (`knowledge-query/index-data/`, the 155M built index)
lives in the install area and is invisible to the pack manifest. A swap-and-delete
redeploy (`mv old old.bak`, delete after proof) therefore destroys that data unless the
deploy procedure inventories it first; the failure only surfaced because the plan
mandated a boot smoke of the deployed artifact (`index not built` at first start — a
gate blind spot that a syntax-level check could never catch). Rule: before any
install-area swap, list the deployed dir's runtime-data dirs and carry them across;
record them in the install MANIFEST with a migration hint.

## Corollary — mechanical checks catch what eyeballing passes

The same migration's `dist-check` `readlink` assertion caught a nested symlink bug
(`~/nop-git/nop-git` created inside the leftover empty dir) that manual inspection had
passed. When a plan promises a filesystem/layout result, bind its verify key to
assertions over the exact promised shape (targets, executable bits, file presence), not
just "the command runs". The fix belongs in the check, and the check belongs in the plan
before execution starts.
