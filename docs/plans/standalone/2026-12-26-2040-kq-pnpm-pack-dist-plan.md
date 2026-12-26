---
status: active
mission: standalone
work-item: local:kq-pnpm-pack-dist
verify: [pack-check]
---

# 2026-12-26-2040 kq pnpm pack-to-dist Plan

> Source: user ruling 2026-12-26 — the knowledge-query deployment in `~/nop-dist/nop-app-kms/` must be a pnpm-produced package, not a copied `node_modules`. Successor to the closed `2026-12-26-2010-nop-dist-install-area-plan` (Phase 3 knowledge-query contract).

## Current Baseline

- `tools/knowledge-query` runs TypeScript natively (`node server.ts serve`, Node >=25 type-stripping); it has NO build step, so a deploy always needs `node_modules` (runtime deps: js-yaml, drizzle-orm, @langchain/langgraph, bcryptjs + @langchain/core peer).
- The deployed `~/nop-dist/nop-app-kms/knowledge-query/` is a `cp -R` of the repo dir including its `node_modules` — provenance-untraceable, the exact flaw the user rejected.
- Control path: `~/nop-dist/nop-app-kms/bin/knowledge-query` wrapper → deployed `scripts/kqs-ctl.mjs` with `KQS_CTL_ROOT=/Volumes/data2/app/nop-app-kms` (explicit root override; the service indexes repo data).
- `pnpm` is the repo's package manager (`pnpm-lock.yaml` present in `tools/knowledge-query/`).
- pdf-pipeline is out of scope: zero runtime deps, symlink deploy already correct.

## Goals

- A repeatable pack pipeline: one command stages knowledge-query (server source + config + lockfile) into a clean staging dir and runs `pnpm install --prod --frozen-lockfile` there — the staging output is the deployable artifact.
- `~/nop-dist/nop-app-kms/knowledge-query/` is replaced by that artifact (old copied node_modules deleted, not merged).
- MANIFEST records pack provenance: command, lockfile hash, pack date; `public-tool-locations.md` wording updated from "real copy" to pnpm-packed artifact.

## Non-Goals

- No esbuild/tsup bundling (langchain dynamic imports make it risky; native type-stripping is the chosen runtime model).
- No change to service runtime behavior, ports, auth, or the kqs-ctl control path.
- pdf-pipeline deploy contract unchanged.

## Task Route

- Type: `implementation-only change` (build/deploy surface of a machine-level install)
- Owner Docs: `docs/context/public-tool-locations.md`
- Skill Selection Basis: none apply.

## Infrastructure And Config Prereqs

- `pnpm` on PATH (executor verifies `pnpm --version` first; if absent, STOP and report).
- Rollback: the current copied deployment stays intact until the new artifact passes checks; replace only after pack verification (swap, don't delete-then-hope).

## Phase 1 — Pack pipeline in the repo

Targets: `tools/knowledge-query/package.json`, `tools/knowledge-query/scripts/pack-dist.mjs`

Skill: none

- [x] Add: `scripts/pack-dist.mjs` — stages `server.ts`, `index.ts`, `src/`, `scripts/kqs-ctl.mjs`, `config.default.yaml`, `config.erp.yaml`, `libraries.yaml`, `public/`, `tsconfig.json` (typecheck parity, review rec 4), `package.json`, `pnpm-lock.yaml` into a clean staging dir (`--out`, default `_tmp/dist/knowledge-query/` inside the package), then runs `pnpm install --prod --frozen-lockfile --ignore-scripts` inside it; refuses to pack a dirty lockfile-vs-source state; prints the staged file count + lockfile sha256. (Review-verified: all src imports resolve within `src/`; peer `@langchain/core` is auto-installed via lockfile `importers` deps; no dep needs postinstall.)
- [x] Add: `"pack:dist": "node scripts/pack-dist.mjs"` script in `package.json`.
- [x] Proof: `pnpm pack:dist` exits 0 in `tools/knowledge-query/`; staged dir contains `server.ts`, `src/`, `node_modules/js-yaml/package.json` (freshly installed), NO devDependencies (e.g. no `node_modules/.bin/eslint`); `node scripts/kqs-ctl.mjs status` still exits cleanly in the repo (no regression to the dev layout).

Exit Criteria:

- [x] Pack command reproducible and verified end-to-end in the repo.
- [x] No owner-doc update required (Phase 2 covers it).
- [x] `docs/logs/` updated — satisfied by the aggregate entry in Phase 2.

## Phase 2 — Deploy artifact to nop-dist + docs + log

Targets: `~/nop-dist/nop-app-kms/knowledge-query/**`, `~/nop-dist/nop-app-kms/MANIFEST.md`, `docs/context/public-tool-locations.md`, `docs/logs/2026/12-26.md`

Skill: none

- [x] Fix: pre-swap guard (review rec 1): run the deployed `scripts/kqs-ctl.mjs status`; require "not running" before swapping — if a kq service is running, `stop` it first (swap deletes `_tmp/kqs` pid state and open handles break). Record the status result.
- [x] Fix: replace `~/nop-dist/nop-app-kms/knowledge-query/` with the Phase 1 artifact. Mechanism (review rec 2): pack to a temp out-dir ON THE SAME VOLUME as `~/nop-dist` (cross-device `mv` is copy+rm, not atomic), then `mv knowledge-query knowledge-query.old.bak && mv <staged> knowledge-query`; after pack-check passes, delete `knowledge-query.old.bak`. Delete the old copied `node_modules` entirely — no merge. Same dir path preserved so the wrapper and `KQS_CTL_ROOT` contract stay valid.
- [x] Fix: update `~/nop-dist/nop-app-kms/MANIFEST.md` knowledge-query entry: deployed artifact = `pnpm pack:dist` output, pack date, lockfile sha256, node_modules decision (pnpm `--prod --frozen-lockfile`, no copy).
- [x] Fix: `docs/context/public-tool-locations.md` — the nop-app-kms row wording: knowledge-query is a pnpm-packed artifact (`pnpm pack:dist`), not a copy; pdf-pipeline symlink contract unchanged.
- [x] Add: aggregate log entry in `docs/logs/2026/12-26.md` (user ruling: pnpm packaging; copy rejected).
- [x] Proof (verify key `pack-check`): run from repo root —

  ```sh
  cd tools/knowledge-query && pnpm pack:dist --out /tmp/kq-pack-verify && cd ../.. \
  && test -f /tmp/kq-pack-verify/server.ts \
  && test -f /tmp/kq-pack-verify/node_modules/js-yaml/package.json \
  && test ! -e /tmp/kq-pack-verify/node_modules/.bin/eslint \
  && test -f ~/nop-dist/nop-app-kms/knowledge-query/server.ts \
  && test -f ~/nop-dist/nop-app-kms/knowledge-query/node_modules/js-yaml/package.json \
  && bash -n ~/nop-dist/nop-app-kms/bin/knowledge-query \
  && LOCK=$(shasum -a 256 tools/knowledge-query/pnpm-lock.yaml | cut -d' ' -f1) \
  && grep -q "$LOCK" ~/nop-dist/nop-app-kms/MANIFEST.md
  ```

  — exit 0 required; record in `## Verification` as `- pass pack-check <runId> exit=0`.
- [x] Proof (review rec 3): boot smoke of the deployed artifact — from `~/nop-dist/nop-app-kms/knowledge-query/` run `KQS_CTL_ROOT=/Volumes/data2/app/nop-app-kms node scripts/kqs-ctl.mjs start`, wait until `status` exits 0 (ready), then `stop`; record both exit codes. This is a temporary start for proof only; the service ends stopped.

Exit Criteria:

- [x] nop-dist deployment is a pnpm artifact; no copied node_modules remains anywhere under it.
- [x] `docs/context/public-tool-locations.md` matches reality (current tense).
- [x] Log entry written; `pack-check` passes.

## Execution

- Executor: exec-kq-pack

## Draft Review Record

- dispatch review #review-r1-2026-12-26-2040-kq-pnpm-pack-dist-plan-iter1-01-c91d4e6a to review-kq-pack
- 2026-12-26：iteration 1，共识 pass #review-r1-2026-12-26-2040-kq-pnpm-pack-dist-plan-iter1-01-c91d4e6a

## Verification

- pass pack-check exec2 exit=0
- boot smoke of deployed artifact: `kqs-ctl.mjs start` exit=0 (pid 19624, port 8120, health ok=true index.present=true) → `status` exit=0 (ready) → `stop` exit=0 → final `status` exit=3 (not running); service ends STOPPED.

## Closure

- dispatch audit #audit-r1-2026-12-26-2040-kq-pnpm-pack-dist-plan-round1-01-3f7a2c19 to audit-kq-pack
- accepted #audit-r1-2026-12-26-2040-kq-pnpm-pack-dist-plan-round1-01-3f7a2c19: independent audit passed — auditor's own pack-check exit=0 (exact ## Verification command, staged tree matches manifest incl. js-yaml + @langchain/core, no .bin/eslint, staging cleaned), deployed artifact verified (fresh node_modules 2026-12-26, no broken symlinks, require js-yaml ok, no .old.bak/.pack-tmp leftovers under ~/nop-dist), auditor's own boot smoke start=0 → status=0 → stop=0 → final status=3 with port 8120 free, lockfile sha256 recomputed and matches MANIFEST, doc checks + plan-status --check exit=0.

## Deferred But Adjudicated

- classification: plan-manifest gap, resolved during execution — the staged-file manifest did not include `index-data/` (built index: kb.sqlite + blobs, 155M), which `kqs-ctl.mjs` resolves relative to the deployed package root, so the first boot-smoke start failed with "index not built". Resolved by `cp -R` of `index-data/` from `knowledge-query.old.bak` into the new deploy (service data, not node_modules; no copied dependency tree). Deliberately NOT adopted into `pack-dist.mjs`: the index is deployment data built by `node index.ts`, not source — a fresh pack on a new machine legitimately boots without it. Successor (optional, not required): a `pack:dist --with-index` opt-in if redeploy-with-index reuse is ever wanted.
