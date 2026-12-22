---
status: active
mission: multi-format-document-pipeline
work-item: M0-WI3
verify: [engine-test, package-test, docs]
---

# multi-format-wi3-office-engine-adapter Conversion engine adapter contract

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M0-WI3; engine evidence `tools/ingest-pipeline/tests/corpus/office/matrix.md`; strategy `docs/discussions/2026-12-22-2130-office-format-support.md`.
> Related: WI4 (OOXML conversion) and WI5 (legacy/ODF) consume this contract; WI2 measured the engine.

## Current Baseline

- WI2 is delivered (`a696de0`): the matrix proves `nop-cli` 2.0 converts docx/xlsx/pptx, exits 0 on empty output, and extracts assets only for docx.
- There is no reusable Office engine adapter. S2 is MinerU-specific (`tools/ingest-pipeline/src/core/stages/s2-convert.mjs`) and the matrix drives nop-cli directly, so WI4/WI5 would otherwise duplicate spawn, timeout, cleanup and validation logic.
- `config.default.yaml` has `engines.converter` (MinerU) but no `engines.office`; `validateConfig` does not know an Office engine.
- The roadmap WI3 line is unchecked.

## Goals

- One adapter module, `createOfficeEngine(...)`, that later work items call instead of spawning `nop-cli` themselves:
  - config-driven command, version floor, timeout, size caps and kill grace;
  - per-call temp-dir confinement with guaranteed cleanup;
  - timeout and cancellation that actually kill the child;
  - output validation with an injectable format validator (a zero exit code is not proof);
  - one closed error vocabulary;
  - deterministic provenance (no timestamps, durations or temp paths).
- A fake engine fixture and behavior tests covering success and every failure mode.

## Non-Goals

- Wiring the adapter into S0/S2 or adding a source-format dispatch (WI7).
- Format-specific conversion semantics, markdown/HTML shape validation per format, or asset policy (WI4/WI5).
- Changing the matrix (WI2) or the corpus (WI1).
- An HTTP engine mode: the CLI is the only supported mode; a service mode would be a separate adapter.
- Legacy JS parsers (WI5).

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages, Configuration, Testing).
- Skill Selection Basis: no session skill governs an internal engine adapter; `Skill: none`. The `office` skill is for producing Office deliverables, not for spawning a converter, and the git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Every test uses the fake engine, so Java and `nop-cli` are not required for the proof; the real engine is already measured by the WI2 matrix.
- No network, model endpoints, ports or secrets.
- Verification command binding for the frontmatter keys:
  - `engine-test` = `node --test tools/ingest-pipeline/tests/office-engine.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No data migration; every temp directory is removed in a `finally` path.

## Phase 1 — Contract and configuration

Targets: `tools/ingest-pipeline/src/core/office-engine.mjs`, `tools/ingest-pipeline/src/config.mjs`, `tools/ingest-pipeline/config.default.yaml`, `tools/ingest-pipeline/tests/config.test.mjs`
Skill: none

- [x] Decision: the public interface is
  `createOfficeEngine({ config, log = () => {}, env = process.env }) -> { convert(request) }`.
  `config` is the resolved `engines.office` object (not the whole pipeline config); `env` is the environment used for PATH lookup and passed to the child; `format` is one of `docx|pptx|xlsx`; `target` is one of `md|shtml`. `convert({ inputPath, format, target, outDir, signal, validateOutput })` resolves to `{ outputPath, assetsDir, outputBytes, outputSha256, assets, provenance }` or rejects with one `OfficeEngineError`.
- [x] Decision: `env` is merged over the process environment (`{...process.env, ...env}`) for PATH lookup and the child, never a wholesale replacement; `outDir` is created recursively (a failure is `output-invalid` detail `out-dir`); `validateOutput` is optional, may be sync or async, and its `{ok: false, reason}` or a thrown non-`OfficeEngineError` maps to `output-invalid` while a thrown `OfficeEngineError` propagates.
- [x] Decision: `target` is the single source of truth: it must be a supported pair and the output file is exactly `out.<target>` (`out.md` / `out.shtml`); no extension is derived from anything else. `outputPath` is the absolute `<outDir>/out.<target>`; `assetsDir` is the absolute `<outDir>/media` when a docx conversion extracted assets, else null; `assets` is `[{name, bytes, sha256}]` and each `name` is one path segment.
- [x] Decision: `provenance` is `{ engine, engineVersion, format, target, argvTemplate, outputBytes, outputSha256 }` where `engine = path.basename(resolvedCommand)` (for example `nop-cli`, never the absolute path), `engineVersion` is the parsed version string (for example `2.0`, not the raw `--version` line), and `argvTemplate` is a string array with relative names only (`["convert","-a","media","-o","out.md","input.docx"]`). No timestamp, duration or absolute path is recorded.
- [x] Decision: the closed error vocabulary is `engine-missing` (spawn ENOENT), `spawn-failed` (any other spawn error, e.g. EACCES), `engine-version`, `input-invalid` (missing, not a regular file, symlink, extension not matching the format, or larger than `max-input-bytes`), `unsupported-pair`, `timeout`, `cancelled`, `engine-failed`, `empty-output`, `output-too-large`, `output-invalid`. Each error carries `{code, message, detail?, exitCode?, signal?, stderrTail?}`; `stderrTail` is bounded to 4 KiB, `message` never contains the temp path, and a `validateOutput` reason lands in `detail`.
- [x] Decision: the supported pairs are `docx→md`, `pptx→md`, `xlsx→md`, `xlsx→shtml`; the pair is validated from `format` + `target` alone and `-a media` is passed only for docx. Anything else is `unsupported-pair`. WI4/WI5 extend the table, not the adapter.
- [x] Add: `engines.office` config keys with defaults `{command: "${NOP_CLI:-nop-cli}", min-version: "2.0", timeout-ms: 120000, kill-grace-ms: 2000, max-input-bytes: 134217728, max-output-bytes: 67108864, max-stdio-bytes: 65536}`. `command` is one executable string with no arguments and no shell; a value containing whitespace or a shell metacharacter (`;`, `|`, `&`, `$`, `<`, `>`, `(`, `)`, `{`, `}`, `[`, `]`, `*`, `?`, `!`, `#`, `~`, quotes, backslash, backtick) is rejected, a path containing a separator resolves against `packageRoot` then the repo root, and a bare name is looked up on PATH. `min-version` is a string with numeric dot content only (a bare `2.0` YAML number is rejected with a dotted-field error). `validateConfig` rejects a non-string or blank command, a non-string version or one whose content is not numeric dot segments, and any limit that is not a finite positive integer (zero, negative, `NaN` and numeric strings are rejected). `engines.office` is optional in a caller-supplied partial config and validated only when present; `loadConfig` merges the shipped defaults, so the pipeline always sees one.
- [x] Add: config tests for the default block and each invalid shape.
- [x] Proof: `node --test tools/ingest-pipeline/tests/config.test.mjs` exit 0.

Exit Criteria:

- [x] The interface, provenance shape, error vocabulary and pair table are stated in the owner doc and implemented as constants.
- [x] Invalid config fails fast with a dotted field.

## Phase 2 — Adapter implementation

Targets: `tools/ingest-pipeline/src/core/office-engine.mjs`
Skill: none

- [x] Add: a version probe cached per adapter instance and keyed by the resolved command (`command --version`, stdout and stderr combined, 10 s timeout, parsed as the last numeric token, compared segment-wise to `min-version`); ENOENT is `engine-missing`, any other spawn error is `spawn-failed`, and unparsable, too low or a probe timeout is `engine-version`.
- [x] Add: input validation before any copy - regular file, not a symlink, extension matching `format`, size 1..`max-input-bytes` - then `mkdir(outDir, {recursive: true})` (failure is `output-invalid` detail `out-dir`) and `mkdtemp(path.join(outDir, '.office-engine-'))`; the input is copied in as `input.<ext>`, the child runs with `cwd` = that dir and `buildArgv({format, target})` (relative names only), and the dir is removed in `finally` on every path.
- [x] Add: `buildArgv({format, target})` is exported as a pure function returning a fixed array (`['convert','-o','out.md','input.docx']`, `-a media` inserted only for docx); it never interpolates a user filename or shell string.
- [x] Add: stdio is captured up to `max-stdio-bytes` (truncated with a marker); a non-zero exit is `engine-failed` with `exitCode` and the 4 KiB stderr tail.
- [x] Add: the child is spawned `detached: true` on POSIX and a timeout/cancel signals the whole process group (`process.kill(-pid, ...)`: SIGTERM, wait `kill-grace-ms`, SIGKILL) with `child.kill` as the Windows/fallback path, so a grandchild started by the engine does not survive; timeout yields `timeout`, abort yields `cancelled`, and a child that dies from any other signal is `engine-failed` carrying `signal`.
- [x] Add: output validation runs in this order - expected file missing (`empty-output`) → trimmed content empty (`empty-output`, matching the matrix's trimmed-empty rule) → symlink (`output-invalid`) → over `max-output-bytes` (`output-too-large`) → destination already exists (`output-invalid`) → `validateOutput(text)` rejection (`output-invalid`, see the sync/async mapping above). Assets are moved only from the media dir, each regular with a single-segment name and path-confined, and the returned list is sorted by name; an existing `<outDir>/media`, a duplicate asset name or a non-single-segment name is `output-invalid` with detail `asset-destination`, never an overwrite.
- [x] Add: outputs are moved into `outDir` by rename; an existing destination is `output-invalid` (never overwritten).
- [x] Proof: the behavior is covered by Phase 3 before closure.

Exit Criteria:

- [x] A zero exit with missing, empty, oversized or rejected output is an error, never a success.
- [x] No temp directory survives any success or failure path.

## Phase 3 — Fake engine and behavior tests

Targets: `tools/ingest-pipeline/tests/office-engine.test.mjs`, `tools/ingest-pipeline/tests/fixtures/fake-nop-cli.sh`
Skill: none

- [x] Add: a fake engine script whose mode comes from an env var (`ok-docx`, `ok-pptx`, `ok-xlsx-md`, `ok-xlsx-shtml`, `empty`, `whitespace`, `garbage`, `fail`, `hang` (starts a grandchild and writes its pid to `$FAKE_GRANDCHILD_PIDFILE`), `hang-term` (same but traps SIGTERM so SIGKILL escalation is exercised), `oversize`, `bad-version`, `no-version`, `argv-log` (writes JSON argv/cwd to `$FAKE_ARGV_FILE`)).
- [x] Add: tests for success docx (output + media sorted by name + exact provenance deep-equal across two runs, `engine: "fake-nop-cli.sh"`), success pptx→md, success xlsx→md and xlsx→shtml, `engine-missing`, `spawn-failed` (non-executable command), `engine-version` (too low and unparsable), `engine-failed` (exit 1 + stderr tail; a signal death carries `signal`), `empty-output` (missing, zero-byte and whitespace-only), `output-too-large`, `output-invalid` (the `garbage` mode rejected by a custom validator, pre-existing destination, asset destination), `timeout` for both `hang` and `hang-term` (after the grace period `process.kill(grandchildPid, 0)` throws ESRCH), `cancelled` (AbortSignal), `unsupported-pair`, and `input-invalid` (missing, directory, symlink, oversize, wrong extension).
- [x] Add: an argv test on the exported `buildArgv` (fixed array, no user filename) plus a config test that a command containing whitespace or any rejected shell metacharacter fails with a dotted field; the `argv-log` integration case asserts the child received exactly that array (proving `shell: false`).
- [x] Add: a cleanup assertion after every case (no `.office-engine-*` directory remains) and a provenance deep-equal (no absolute path, timestamp or duration).
- [x] Proof: `node --test tools/ingest-pipeline/tests/office-engine.test.mjs` exit 0.

Exit Criteria:

- [x] Every error code in the vocabulary has a test.
- [x] The success tests assert real output bytes, asset hashes and provenance, not just a resolved promise.

## Phase 4 — Owner doc and final verification

Targets: `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-22.md`
Skill: none

- [x] Add: document the adapter contract, `engines.office` configuration and the pair table in the owner doc, including that WI4/WI5 extend the pair table.
- [x] Add: one aggregate log entry (the shared daily log is committed by the coordinator, as in WI1/WI2).
- [x] Proof: `node --test tools/ingest-pipeline/tests/office-engine.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The owner doc is the contract a fresh session reads before wiring S0/S2.
- [x] No owner-doc or log update is silent.

## Execution

- Executor: executor-wi3

## Draft Review Record

- dispatch review #review-run20261222-wi3-1-4c8a1e63 to reviewer-wi3
- 2026-12-22：iteration 1，共识 reject #review-run20261222-wi3-1-4c8a1e63
- dispatch review #review-run20261222-wi3-2-7a5d3f92 to reviewer-wi3
- 2026-12-22：iteration 2，共识 reject #review-run20261222-wi3-2-7a5d3f92
- dispatch review #review-run20261222-wi3-3-1e9b4c07 to reviewer-wi3
- 2026-12-22：iteration 3，共识 reject #review-run20261222-wi3-3-1e9b4c07
- dispatch review #review-run20261222-wi3-4-3f6d2b18 to reviewer-wi3
- 2026-12-22：iteration 4，共识 pass #review-run20261222-wi3-4-3f6d2b18

## Verification

- pass engine-test 2026-12-22-wi3-engine-test exit=0
- pass package-test 2026-12-22-wi3-package-test exit=0
- pass docs 2026-12-22-wi3-docs exit=0
- evidence engine-test: `node --test tools/ingest-pipeline/tests/office-engine.test.mjs` → 26 tests / 26 pass / 0 fail; all 11 error codes exercised; every case uses the fake engine (no java, nop-cli or network).
- evidence package-test: `pnpm -C tools/ingest-pipeline test` → 201 tests / 201 pass / 0 fail (includes the new office-engine and config suites).
- evidence docs: `npm run check:docs` → exit 0 (reference and timeliness checks clean; the garbled-text heuristic is non-blocking and reports pre-existing candidates).
- note: the fake engine also implements `no-output` and `self-kill`, which the required empty-output(missing) and engine-failed(signal) cases need; `hang`/`hang-term` write the grandchild pid and the tests assert `process.kill(pid, 0)` reaches ESRCH after the grace period.
- note: the "command containing whitespace or any rejected shell metacharacter" config test lives in `tools/ingest-pipeline/tests/config.test.mjs` (Phase 1 target) next to the other `engines.office` shapes.

- pass engine-test 2026-12-23-wi3-engine-test-rework exit=0 payload=27b542e3bc90a33b3d12380b9d3dd23e8e70ce0f968dfa3d20b7bcb40a40765d
- pass package-test 2026-12-23-wi3-package-test-rework exit=0 payload=27b542e3bc90a33b3d12380b9d3dd23e8e70ce0f968dfa3d20b7bcb40a40765d
- pass docs 2026-12-23-wi3-docs-rework exit=0 payload=27b542e3bc90a33b3d12380b9d3dd23e8e70ce0f968dfa3d20b7bcb40a40765d
- payload 27b542e3bc90a33b3d12380b9d3dd23e8e70ce0f968dfa3d20b7bcb40a40765d base=52b4366b5c682a29c9e705806dbae9246606a604 paths=["docs/architecture/ingest-pipeline.md","docs/plans/multi-format-document-pipeline/2026-12-22-2345-wi3-office-engine-adapter-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/config.default.yaml","tools/ingest-pipeline/src/config.mjs","tools/ingest-pipeline/src/core/office-engine.mjs","tools/ingest-pipeline/tests/config.test.mjs","tools/ingest-pipeline/tests/fixtures/fake-nop-cli.sh","tools/ingest-pipeline/tests/office-engine.test.mjs"]
- rework evidence engine-test: `node --test tools/ingest-pipeline/tests/office-engine.test.mjs` → 30 tests / 30 pass / 0 fail. CF1 regression (hang-survivor: the direct child dies on SIGTERM, a TERM-ignoring grandchild with redirected stdio survives) fails on the pre-fix code and passes now; the CF4 grace assertion uses timeout-ms 100 < kill-grace-ms 400 so it cannot pass on the timeout alone; every convert test asserts that no `.office-engine-*` directory remains.
- rework evidence package-test: `pnpm -C tools/ingest-pipeline test` → 205 tests / 205 pass / 0 fail.
- rework evidence docs: `npm run check:docs` → exit 0.
- rework note: the unreadable-input case is chmod 0000 because 0400 is still owner-readable on this host; the `shell: false` proof injects the metacharacter through the engine command path because every argv element is metacharacter-free by contract (asserted across the pair table).

## Closure

- dispatch audit #audit-run20261222-wi3-1-8b3e6f24 to auditor-wi3
- rejected #audit-run20261222-wi3-1-8b3e6f24: 26/26 adapter and 201/201 package tests pass with all 11 error codes exercised, but SIGKILL escalation is cancelled when the direct child closes (a TERM-ignoring grandchild survives) and an unreadable input escapes as a raw EACCES Error carrying the temp path; validation order also drifts from plan:87/owner doc:101.
- dispatch audit #audit-run20261223-wi3-2-6a9d1f47 to auditor-wi3
- accepted #audit-run20261223-wi3-2-6a9d1f47: CF1–CF4 verified fixed; engine-test 30/30, package-test 205/205, check:docs exit 0; independent probes confirmed the survivor grandchild is SIGKILLed after grace (792 ms, pid ESRCH), unreadable input is `input-invalid/unreadable` with no temp path, and `output-destination` precedes the validator; roadmap WI3 unticked, no commit; payload pending coordinator (shared daily log excluded); ownership=whole-files payload=27b542e3bc90a33b3d12380b9d3dd23e8e70ce0f968dfa3d20b7bcb40a40765d

## Closure Findings

- [x] CF1 (Fix): do not clear the grace timer when `killedFor` is set; SIGKILL must reach the surviving process group, with a regression test where a TERM-trapping grandchild with redirected stdio survives the direct child.
- [x] CF2 (Fix): wrap `copyFile`, asset `readFile`, renames and `rm` into `OfficeEngineError` with stable code/detail and a temp-path-free message; test an unreadable (0400) input.
- [x] CF3 (Fix, non-blocking): check the destination before `validateOutput` so an existing `out.md` reports `output-destination`; add the combined test.
- [x] CF4 (Fix, non-blocking): strengthen the timeout tests (grandchild alive at least until the grace period; a `hang-term` grandchild that ignores TERM), assert cleanup in every convert test, and make the `shell: false` argv test use a metacharacter-bearing argument.

## Deferred But Adjudicated

### HTTP/service mode for the Office engine

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the CLI is the only mode the matrix measured; a service mode would be a new adapter behind the same interface and can be added when a deployment needs it.
- Successor Required: `no`
