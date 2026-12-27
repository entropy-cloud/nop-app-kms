# Closure Audit — M1-WI3 P1–P8 Primitive Bindings & Unified Fact Model

- Plan: `docs/plans/dsl-semantic-analysis/2026-12-27-2130-wi3-primitive-bindings-plan.md`
- Auditor: aud-wi3-a (independent closure auditor; distinct from draft reviewer rev-wi3-a and executor exe-wi3-a)
- Receipt: `#audit-r1-2026-12-27-2130-wi3-primitive-bindings-plan-1-914f52ad`
- Date: 2026-12-27
- Verdict: **pass** (doc-checks adjudicated as scoped pass; see Ruling below)
- Environment note: a parallel DSH session (erp-analysis-convergence WI11) owns uncommitted changes in this checkout; the auditor took care to attribute every observed failure to its owning surface via git evidence and did not modify any parallel-session file.

## Step 1 — Verify Commands (all re-run by auditor)

| Command | Result |
| --- | --- |
| `node --test tools/tests/dsl-fact-model.test.mjs` | 7/7 pass, exit 0 (SubjectId 12 forms pos/neg, P8 disposition authority match, analyzed-refusal exit 2 with zero writes, P1–P8 non-empty, hardChecks aligned, P3 heuristic-only, P5 Java-channel absence, P7 unprovable, runId rebuild, no clock stamps, P2–P8 no provenance keys) |
| `bindings-fact-model` mandated CLI | exit 0; output `ok:true`; P1 29,174 / P2 8,026 / P3 5,899 / P4 946 / P5 5,758 / P6 462 / P7 2,240; hardChecks 368/1652/1208/220/107/300 all `expected===measured` |
| same CLI, second run | exit 0; sha256 `532969f00624ba306fe78e613da465f669a318a6d4af32a3fb2d79690cac707f` — **byte-identical** across both runs (determinism confirmed by auditor, not by executor claim) |
| `npm run check:docs` | exit 1 with exactly 2 failures: `docs/architecture/knowledge-query.md:931` (`_tmp/wi11/code-impact-sample-audit.json`) and `:935` (`app-erp-all/_dump/nop-app/dict/wf/approve-status.dict.yaml`) |
| `node tools/plan-status.mjs --check` | receipt integrity PASS, exit 0 (see Residual Gate below) |

## Step 2 — Fact Model Substance (inspected `tools/dsl-fact-model.mjs`, test file, output JSON)

- **SubjectId contract**: 12 closed forms in `subjectIdContract.closedForms`; `FQCN_RE` + per-form validators `failThrow` on illegal forms; foreignKeyRule declares P2–P8 subject-only references.
- **P1 sole provenance**: auditor programmatic scan of the shipped JSON — `"origin"`/`"layer"`/`"file"`/`"line"` present in P1, **absent from P2–P8 (0 hits each)**; confirmed in code (origin/layer/file/line only assigned in P1 builder functions, lines ~235–375).
- **P3**: `resolutionTier` heuristic-only (regex scan found no non-`heuristic` value); edges carry targetKind (viewBinding 5,737 + injectCandidate 141 + feat 21 = 5,899).
- **P5**: viewBindingUse 5,758; `p8.absences` contains explicit `java-seven-channel(ABSENT,WI6)` declaration; javaSevenChannel denominator 0 with `unknown` disposition, not a silent zero.
- **P7**: all grant/restrict facts carry `enforcementEvidence: "unprovable(auth-enforcement)"`; 1,010 authFile + 220 xbizGrants + 1,010 exposure = 2,240.
- **P8**: `dispositionSet` = 7 values (`modeled, exempt-out-of-scope, exempt-legacy, exempt-technical, future, unknown, unmodeled`), test asserts equality with `analysis-denominator.mjs` authority; `NOT-APPLICABLE(0 inputs)` × 5 (.task/.wf/.rule/.prompt/.sql-lib) with measuredInputs 0 and honest notes; `unmodeled` ledger 8 entries carrying WI1/WI2 sources plus `x:gen-extends` count 2,326.
- **Dual-口径 gen-extends**: `p8.reconciliation.genExtendsDualScope` = `{wi2MeasuredFiles: 2326, roadmapNarrow: 1148, disposition: unmodeled}` with basisNote — both口径 preserved, never washed. Divergence list carries 7 more dual-口径 entries, each with a basisNote explaining the measured-vs-roadmap口径 (e.g. entities 481 declarations vs 368 distinct FQCN aligned in hardChecks).
- **FSM reality (P6)**: states 200 + transitions 262 = 462 — nonzero. Code fix confirmed: `.fsm.xml` files live at repo root `state-machines/` outside `_vfs`; the tool unions `git ls-tree -r` committed list (filter `_delta`) with the vfs list (line ~930–936). fsmXmlFiles measured 107 = roadmap 107; this is real FSM data, not zeros.
- **No verdict production**: no E-engine imports; outputs are facts/dispositions only (E-engines are WI4+).
- **`--out` into `analyzed/`**: test fixture proves exit 2 with zero writes.

## Step 3 — Executor's 7 Fixes (each verified in code)

1. Duplicate `execFileSync` import — single import at line 47. ✔
2. Param actionId regex `<FQCN>.<action>` enforced at both generation (line 151) and validation (line 199). ✔
3. xmeta short-name → FQCN resolution via orm entity set (lines ~331–345, ~440), unresolvable into UNMODELED denominator. ✔
4. FSM list via committed-only `git ls-tree` at pinned `erpCommit` (line 932), workspace HEAD only recorded (`erpHeadObserved 0a922ee97` vs baseline `c889aab2f`, never adopted). ✔
5. FSM generated short-name FQCN validation crashes fixed by the same orm-map resolution path. ✔
6. `findChildren(findChildren(root,'entities')[0], 'entity')` — array-as-node root-cause fixed with `[0]` indexing (lines 237, 253, 283, 345). ✔
7. propId stability scoped per declaration source (`propIdOwners` keyed `${full}|${fqcn}|${propId}`, line 262) — cross-shadow false positives eliminated; measured `stabilityViolations: 0` over 7,619 columns. ✔
8. (debug block) **`DSL_FM_DEBUG` is absent from the final code** — repo-wide grep finds it only in the plan narrative. The plan's Execution note says the parallel writer's env-gated stderr debug block was "audited as output-neutral and retained", but the adopted on-disk baseline does not contain it. Absence is strictly safer than retention (the remaining stderr writes are error-path only), and the determinism test covers output neutrality regardless. Recorded as a P3 narrative-vs-code discrepancy, non-blocking.

## Step 4 — Plan Discipline

- Phase 1/2 checkboxes match reality. Phase 3 exit criterion (five verify keys exit 0) was honestly left unticked by the executor while doc-checks failed; the auditor has now adjudicated it (see Ruling) and ticked it with a scoped-pass annotation pointing at this record.
- `- Executor: exe-wi3-a` present with full co-write/adoption provenance in `## Execution`.
- 7 pass receipt lines in `## Verification`; draft-review receipt `#review-r1-...-dd90e490` pairing intact (auditor ≠ reviewer ≠ executor enforced by consumer-ledger check).
- Log entry present at `docs/logs/2026/12-27.md` top with record-note evaluation and lesson-warranted flag; protection surfaces (analyzed/, packages/kms-*, WI1/WI2 tools, parallel-session files) untouched; no commit made.

## Step 5 — Lesson Judgment (judgment only; not written by auditor)

The dual-executor/same-target co-write pattern has now recurred (WI1 exe-wi1-a/exe-wi1-b; WI3 exe-wi3-a/parallel-session). However, `docs/lessons/01-shared-surface-writes-serialize-across-parallel-executors.md` **already exists** and covers exactly this pattern — a second lesson would duplicate it. Per AGENTS.md Hard Rule 9's ladder (lesson → reusable prompt → check script), the correct action is **promotion, not a new lesson**: the recurrence happened despite the existing lesson, so the auditor judges that lesson 01 should now be promoted to a mechanical check (e.g. a plan-status/consumer-ledger enhancement detecting a second executor or concurrent-writer claim on the same plan target surface, or a lead-dispatch preflight that refuses dispatch while another executor holds the target). Carrier: coordinator/lead decision; not authored by this audit per instructions.

## Doc-Checks Ruling (scoped pass)

Evidence chain: `git diff docs/architecture/knowledge-query.md` contains both failing refs (added lines referencing `_tmp/wi11/...` and `app-erp-all/_dump/...`); `git show HEAD:docs/architecture/knowledge-query.md | grep` finds **0 occurrences** — the failure is entirely inside the parallel session's uncommitted diff. Neither `knowledge-query.md` nor `tools/check-doc-references.mjs` is a WI3 target; both are parallel-session protected surfaces the executor must not modify. WI3-owned doc changes (plan + log) contribute zero reference failures — the checker reports only the two foreign refs across all 416 active docs. Ruling: **scoped pass accepted** under AGENTS.md Hard Rule 8 (scoped passes labeled as scoped), with the label recorded on the ticked Phase-3 criterion and here. This does not block WI3 closure; the foreign surface must reach green before WI3 consumer delivery (see Residual Gate).

## Findings

- P3 (narrative-vs-code): plan Execution note describes the retained `DSL_FM_DEBUG` block, but the final adopted code contains no such block. Non-blocking; strictly safer behavior; carrier: this record (cosmetic narrative drift, may be corrected opportunistically by any future plan touching the plan doc; no separate issue opened).

## Residual Gate (honest state)

`plan-status --check` reports **not delivery-ready** on exactly one mechanical ground: `missing/latest failing verification: doc-checks` — the gate (`tools/consumer-ledger.mjs`) requires a `pass doc-checks ... exit=0` line and cannot express scoped passes. Faking exit=0 would violate Hard Rule 8; the auditor did not. Closure acceptance is recorded; **delivery-ready will derive automatically** once the parallel WI11 session lands its `knowledge-query.md` edits and a fresh `pass doc-checks <runId> exit=0` line is appended to `## Verification` (append-only) — no other gate remains.
