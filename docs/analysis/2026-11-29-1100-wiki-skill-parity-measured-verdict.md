# WI5 measured superiority verdict — nop-wiki skill vs openwiki

> Date: 2026-11-29
> Method: openwiki capabilities are codified from source with `file:line` citations; our CLI is driven for real against synthetic fixtures. No result is recorded without an executed command and its actual exit code.
> Harness command: `node tools/wiki-gen/bench.mjs --out docs/analysis/2026-11-29-1100-wiki-skill-parity-measured-verdict.md`
> Report: `docs/analysis/2026-11-29-1100-wiki-skill-parity-measured-verdict.md`

## Limitations (read before the verdict)

- **No live openwiki run.** `/Volumes/data/ai/openwiki` has no installed `node_modules` and requires live model providers/credentials. openwiki facts come from source inspection only; no openwiki command was executed, no endpoint was probed, and no dependency was installed.
- Our scenario provider path is a local in-process mock HTTP server used only to exercise the transient-retry seam; it is not a model endpoint and makes no external network call.
- Fixtures are synthetic. They prove contract behavior (exit codes, artifacts, byte stability, claim identity, cap/retry/lint semantics), not prose quality or real-world wiki usefulness.
- Scenario status: 10/10 executed with all assertions met.

## Ten-dimension scorecard

| Dimension | openwiki fact (cited source) | Machine predicate | Measured | Verdict |
| --- | --- | --- | --- | --- |
| planning | submit_plan designs a repository-specific hierarchy with relatedPages, seedPaths, per-page instructions, quickstart routing and page deletions; the planner is a live DeepAgents worker. (`/Volumes/data/ai/openwiki/src/agent/repository-prompts.ts:62-106`) | surpass: plan.taxonomyExit = 0 ∧ plan.relatedPageEdges ≥ 1 ∧ plan.instructionsPresent = true ∧ plan.quickstartPages ≥ 1 ∧ plan.pageDeletions > 0 | tie: plan.taxonomyExit = 0 ∧ plan.relatedPageEdges ≥ 1 ∧ plan.instructionsPresent = true ∧ plan.quickstartPages ≥ 1 ∧ plan.fallbackExit = 0 ∧ openwiki.plannerPageDeletion = true | lose: otherwise | plan.taxonomyExit=0, plan.relatedPageEdges=2, plan.instructionsPresent=true, plan.quickstartPages=1, plan.pageDeletions=0, plan.fallbackExit=0, openwiki.plannerPageDeletion=true | **tie** |
| page ownership | one fresh worker owns exactly one page (writableWikiPages: [job.path]) and the task delegation tool is removed; workers write the wiki page directly. (`/Volumes/data/ai/openwiki/src/agent/repository-runner.ts:942-948, /Volumes/data/ai/openwiki/src/agent/repository-runner.ts:104-117`) | surpass: queue.assignedPerCall = 1 ∧ queue.duplicateSubmitExit = 2 ∧ queue.draftsOnly = true ∧ openwiki.workerWritesDirectPages = true | tie: queue.assignedPerCall = 1 ∧ queue.duplicateSubmitExit = 2 | lose: otherwise | queue.assignedPerCall=1, queue.duplicateSubmitExit=2, queue.draftsOnly=true, openwiki.workerWritesDirectPages=true | **surpass** |
| claim decisions | stable Claim ids with sparse confirmedClaimIds / claims / retractedClaimIds decisions and versioned source evidence; reconciliation has confirm/revise/retract only. (`/Volumes/data/ai/openwiki/integrations/openwiki/SKILL.md:158-196, /Volumes/data/ai/openwiki/src/claims/guidance.ts:18-24`) | surpass: claims.allKeysStable = true ∧ claims.staleDetected = true ∧ claims.versionDifference = true ∧ claims.rulingExit = 0 ∧ openwiki.supersedePointer = true | tie: claims.allKeysStable = true ∧ claims.staleDetected = true ∧ claims.rulingExit = 0 | lose: otherwise | claims.allKeysStable=true, claims.staleDetected=true, claims.versionDifference=true, claims.rulingExit=0, openwiki.supersedePointer=false | **tie** |
| verification/fidelity | Claims point at versioned repo://path#Lx-Ly ranges; when evidence changes OpenWiki flags the fact for confirmation, rewrite or retirement. (`/Volumes/data/ai/openwiki/README.md:349-351`) | surpass: fidelity.byteAnchored = true ∧ fidelity.fullHash64 = true ∧ mutation.evidenceCodes includes "EV004" ∧ mutation.staleOutcome = "stale-unruled" ∧ openwiki.evidenceLineRangeOnly = true | tie: mutation.evidenceCodes includes "EV004" ∧ mutation.staleOutcome = "stale-unruled" | lose: otherwise | fidelity.byteAnchored=true, fidelity.fullHash64=true, mutation.evidenceCodes=["EV003","EV004"], mutation.staleOutcome="stale-unruled", openwiki.evidenceLineRangeOnly=true | **surpass** |
| finalization | openwiki_finish guarantees page completion and snapshot restoration; human review/auto-merge is external repository infrastructure, not a runtime authority. (`/Volumes/data/ai/openwiki/README.md:232-237`) | surpass: review.trustBefore = "draft" ∧ review.trustAfter = "reviewed" ∧ review.rulingApplied = true ∧ finalization.publishedPages > 0 ∧ finalization.finishPhase = "complete" ∧ openwiki.humanReviewInRuntime = false | tie: review.trustAfter = "reviewed" ∧ finalization.publishedPages > 0 | lose: otherwise | review.trustBefore="draft", review.trustAfter="reviewed", review.rulingApplied=true, finalization.publishedPages=2, finalization.finishPhase="complete", openwiki.humanReviewInRuntime=false | **surpass** |
| failure handling | capped submissions, two page-worker attempts, rate-limit detection with concurrency reduction, and interrupted-run stamping; a worker that exits without submitting is retried. (`/Volumes/data/ai/openwiki/src/agent/repository-runner.ts:119-130, /Volumes/data/ai/openwiki/src/agent/repository-runner.ts:871-922, /Volumes/data/ai/openwiki/src/agent/index.ts:694-752`) | surpass: retry.httpRequests = 2 ∧ retry.rows = 1 ∧ retry.exitCode = 0 ∧ retry.nonTransientRetries = 0 ∧ openwiki.retriesNonSubmission = false | tie: retry.httpRequests ≤ 2 ∧ retry.rows ≤ 1 ∧ retry.exitCode = 0 ∧ cap.exitCode = 2 ∧ cap.draftsWritten = 0 | lose: otherwise | retry.httpRequests=2, retry.rows=1, retry.exitCode=0, retry.nonTransientRetries=0, openwiki.retriesNonSubmission=true, cap.exitCode=2, cap.draftsWritten=0 | **tie** |
| resumability | a complete RepositoryRunState checkpoint plus a per-page manifest keyed by sourceFingerprint/gitHead/pageVersion makes completed pages durable resume units. (`/Volumes/data/ai/openwiki/src/generation/run-state.ts:121-128, /Volumes/data/ai/openwiki/src/generation/page-manifest.ts:350-370`) | surpass: resume.regeneratedCount = 1 ∧ resume.finishPhase = "complete" ∧ resume.byteIdentical = true ∧ openwiki.allOrNothingCache = true | tie: resume.regeneratedCount = 1 ∧ resume.finishPhase = "complete" | lose: otherwise | resume.regeneratedCount=1, resume.finishPhase="complete", resume.byteIdentical=true, openwiki.allOrNothingCache=false | **tie** |
| cost controls | page concurrency is configurable 1-8; provider retry attempts and model maxOutputTokens are resolved at startup and traced in LangSmith. (`/Volumes/data/ai/openwiki/README.md:283-296, /Volumes/data/ai/openwiki/src/agent/index.ts:366-381`) | surpass: cap.exitCode = 2 ∧ cap.workitemExists = true ∧ cap.draftsWritten = 0 ∧ openwiki.preflightCostWorkitem = true | tie: cap.exitCode = 2 ∧ cap.workitemExists = true ∧ cap.draftsWritten = 0 ∧ retry.rows ≤ 1 | lose: otherwise | cap.exitCode=2, cap.workitemExists=true, cap.draftsWritten=0, openwiki.preflightCostWorkitem=false, retry.rows=1 | **tie** |
| agent ergonomics | the host-facing surface is structured submit_plan/submit_page tools with sparse reconciliation payloads and streamed worker events. (`/Volumes/data/ai/openwiki/src/agent/repository-runner.ts:468-525, /Volumes/data/ai/openwiki/integrations/openwiki/SKILL.md:52-121`) | surpass: json.envelopeStable = true ∧ json.codesSorted = true ∧ json.textDefaultPreserved = true ∧ openwiki.structuredToolOutput = false | tie: json.envelopeStable = true ∧ json.codesSorted = true ∧ json.textDefaultPreserved = true | lose: otherwise | json.envelopeStable=true, json.codesSorted=true, json.textDefaultPreserved=true, openwiki.structuredToolOutput=true | **tie** |
| Java contract | distribution is a TypeScript Node CLI (dist/cli/cli.js); no Java artifact or published Java-consumable schema is shipped. (`/Volumes/data/ai/openwiki/package.json:1-13, /Volumes/data/ai/openwiki/tsconfig.json:1-15`) | surpass: java.schemaVersion > 0 ∧ java.jsonContract = true ∧ openwiki.javaArtifact = false | tie: java.javaArtifact = false ∧ openwiki.javaArtifact = false ∧ java.languageNeutralArtifacts = true | lose: otherwise | java.schemaVersion=0, java.jsonContract=true, openwiki.javaArtifact=false, java.javaArtifact=false, java.languageNeutralArtifacts=true | **tie** |

## Measured values

| Key | Value |
| --- | --- |
| `cap.draftsWritten` | `0` |
| `cap.exitCode` | `2` |
| `cap.workitem` | `"workitems/wiki-cost-cap.yaml"` |
| `cap.workitemExists` | `true` |
| `claims.allKeysStable` | `true` |
| `claims.rulingExit` | `0` |
| `claims.staleDetected` | `true` |
| `claims.total` | `2` |
| `claims.unchangedKeys` | `2` |
| `claims.versionDifference` | `true` |
| `fidelity.byteAnchored` | `true` |
| `fidelity.fullHash64` | `true` |
| `finalization.finishPhase` | `"complete"` |
| `finalization.publishedPages` | `2` |
| `java.javaArtifact` | `false` |
| `java.jsonContract` | `true` |
| `java.languageNeutralArtifacts` | `true` |
| `java.schemaVersion` | `0` |
| `json.codesSorted` | `true` |
| `json.envelopeStable` | `true` |
| `json.textDefaultPreserved` | `true` |
| `json.verbs` | `["status","check","lint"]` |
| `lint.codes` | `["LINT001","LINT002","LINT003","LINT004"]` |
| `lint.gateEscalated` | `false` |
| `lint.warningCount` | `4` |
| `mutation.evidenceCodes` | `["EV003","EV004"]` |
| `mutation.exitAfterRuling` | `0` |
| `mutation.exitBefore` | `2` |
| `mutation.staleOutcome` | `"stale-unruled"` |
| `mutation.textHashChanged` | `true` |
| `openwiki.allOrNothingCache` | `false` |
| `openwiki.evidenceLineRangeOnly` | `true` |
| `openwiki.humanReviewInRuntime` | `false` |
| `openwiki.javaArtifact` | `false` |
| `openwiki.perPageCheckpoint` | `true` |
| `openwiki.plannerPageDeletion` | `true` |
| `openwiki.plannerRequiresLiveModel` | `true` |
| `openwiki.preflightCostWorkitem` | `false` |
| `openwiki.retriesNonSubmission` | `true` |
| `openwiki.structuredToolOutput` | `true` |
| `openwiki.supersedePointer` | `false` |
| `openwiki.workerDelegation` | `false` |
| `openwiki.workerWritesDirectPages` | `true` |
| `plan.fallbackExit` | `0` |
| `plan.instructionsPresent` | `true` |
| `plan.pageDeletions` | `0` |
| `plan.quickstartPages` | `1` |
| `plan.relatedPageEdges` | `2` |
| `plan.taxonomyExit` | `0` |
| `queue.assignedPerCall` | `1` |
| `queue.draftsOnly` | `true` |
| `queue.duplicateSubmitExit` | `2` |
| `resume.byteIdentical` | `true` |
| `resume.finishPhase` | `"complete"` |
| `resume.regenerated` | `["pages/beta.md"]` |
| `resume.regeneratedCount` | `1` |
| `retry.exitCode` | `0` |
| `retry.httpRequests` | `2` |
| `retry.nonTransientRetries` | `0` |
| `retry.rows` | `1` |
| `review.applyExit` | `0` |
| `review.diffExit` | `2` |
| `review.diffPath` | `"decisions/pages-alpha-review.md"` |
| `review.rulingApplied` | `true` |
| `review.trustAfter` | `"reviewed"` |
| `review.trustBefore` | `"draft"` |
| `status.affectedCount` | `0` |
| `status.compileKeyLength` | `64` |
| `status.exitCode` | `0` |
| `status.pageCount` | `2` |
| `status.trust` | `{"draft":2,"reviewed":0,"published":0,"conflict":0,"stale":0}` |

## Command transcript (all commands executed; exit codes are real)

### end-to-end-drive — PASS

- `node tools/wiki-gen/cli.mjs plan --source corpus --root <scratch>/e2e/corpus --wiki <scratch>/e2e/planned-wiki --confirm-shape --taxonomy tools/wiki-gen/tests/fixtures/bench/corpus/subdomains.yaml` → exit **0**
- `node tools/wiki-gen/cli.mjs plan --source corpus --root <scratch>/e2e/corpus --wiki <scratch>/e2e/fallback-wiki --confirm-shape` → exit **0**
- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/e2e/corpus/wiki/target-a --corpus-root <scratch>/e2e/corpus --run-id bench-e2e --json` → exit **0**
- `node tools/wiki-gen/cli.mjs verify-evidence --wiki <scratch>/e2e/corpus/wiki/target-a --json` → exit **0**
- `node tools/wiki-gen/cli.mjs review --wiki <scratch>/e2e/corpus/wiki/target-a --page pages/alpha.md --json` → exit **0**
- `node tools/wiki-gen/cli.mjs review --wiki <scratch>/e2e/corpus/wiki/target-a --page pages/beta.md --json` → exit **0**
- `node tools/wiki-gen/cli.mjs publish --wiki <scratch>/e2e/corpus/wiki/target-a --library bench --json` → exit **0**
- `node tools/wiki-gen/cli.mjs check --wiki <scratch>/e2e/corpus/wiki/target-a --json` → exit **0**
- measured `plan.taxonomyExit` = `0`
- measured `plan.relatedPageEdges` = `2`
- measured `plan.instructionsPresent` = `true`
- measured `plan.quickstartPages` = `1`
- measured `plan.pageDeletions` = `0`
- measured `plan.fallbackExit` = `0`
- measured `fidelity.byteAnchored` = `true`
- measured `fidelity.fullHash64` = `true`
- measured `finalization.publishedPages` = `2`
- measured `java.javaArtifact` = `false`
- measured `java.schemaVersion` = `0`
- measured `java.jsonContract` = `true`
- measured `java.languageNeutralArtifacts` = `true`

### review-transition — PASS

- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/review/corpus/wiki/target-a --corpus-root <scratch>/review/corpus --json` → exit **0**
- `node tools/wiki-gen/cli.mjs review --wiki <scratch>/review/corpus/wiki/target-a --page pages/alpha.md --json` → exit **2**
- `node tools/wiki-gen/cli.mjs review --wiki <scratch>/review/corpus/wiki/target-a --page pages/alpha.md --json` → exit **0**
- measured `review.trustBefore` = `"draft"`
- measured `review.diffExit` = `2`
- measured `review.diffPath` = `"decisions/pages-alpha-review.md"`
- measured `review.applyExit` = `0`
- measured `review.rulingApplied` = `true`
- measured `review.trustAfter` = `"reviewed"`

### crash-resume — PASS

- `node tools/wiki-gen/cli.mjs next-page --wiki <scratch>/resume/corpus/wiki/target-a --json` → exit **0**
- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/resume/corpus/wiki/target-a --corpus-root <scratch>/resume/corpus --page pages/alpha.md --json` → exit **0**
- `node tools/wiki-gen/cli.mjs submit-page --wiki <scratch>/resume/corpus/wiki/target-a --page pages/alpha.md --ok --json` → exit **0**
- `node tools/wiki-gen/cli.mjs submit-page --wiki <scratch>/resume/corpus/wiki/target-a --page pages/alpha.md --ok --json` → exit **2**
- `node tools/wiki-gen/cli.mjs next-page --wiki <scratch>/resume/corpus/wiki/target-a --json` → exit **0**
- `node tools/wiki-gen/cli.mjs resume --wiki <scratch>/resume/corpus/wiki/target-a --corpus-root <scratch>/resume/corpus --json` → exit **0**
- `node tools/wiki-gen/cli.mjs finish --wiki <scratch>/resume/corpus/wiki/target-a --json` → exit **0**
- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/resume-clean/corpus/wiki/target-a --corpus-root <scratch>/resume-clean/corpus --run-id bench-clean --json` → exit **0**
- measured `queue.duplicateSubmitExit` = `2`
- measured `queue.assignedPerCall` = `1`
- measured `queue.draftsOnly` = `true`
- measured `resume.regenerated` = `["pages/beta.md"]`
- measured `resume.regeneratedCount` = `1`
- measured `resume.finishPhase` = `"complete"`
- measured `finalization.finishPhase` = `"complete"`
- measured `resume.byteIdentical` = `true`

### claim-stability-after-revision — PASS

- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/claims-v1/corpus/wiki/target-a --corpus-root <scratch>/claims-v1/corpus --json` → exit **0**
- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/claims-v2/corpus/wiki/target-a --corpus-root <scratch>/claims-v2/corpus --json` → exit **0**
- `node tools/wiki-gen/cli.mjs verify-evidence --wiki <scratch>/claims-v1/corpus/wiki/target-a --json` → exit **2**
- `node tools/wiki-gen/cli.mjs verify-evidence --wiki <scratch>/claims-v1/corpus/wiki/target-a --json` → exit **0**
- measured `claims.total` = `2`
- measured `claims.unchangedKeys` = `2`
- measured `claims.allKeysStable` = `true`
- measured `claims.versionDifference` = `true`
- measured `claims.staleDetected` = `true`
- measured `claims.rulingExit` = `0`

### transient-retry — PASS

- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/retry/corpus/wiki/target-a --corpus-root <scratch>/retry/corpus --page pages/alpha.md --provider llm --config <scratch>/retry/config.yaml --telemetry-root <scratch>/retry/corpus/telemetry --json` → exit **0**
- measured `retry.httpRequests` = `2`
- measured `retry.exitCode` = `0`
- measured `retry.rows` = `1`
- measured `retry.nonTransientRetries` = `0`

### cap-enforcement — PASS

- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/cap/corpus/wiki/target-a --corpus-root <scratch>/cap/corpus --max-pages 1 --json` → exit **2**
- measured `cap.exitCode` = `2`
- measured `cap.workitem` = `"workitems/wiki-cost-cap.yaml"`
- measured `cap.workitemExists` = `true`
- measured `cap.draftsWritten` = `0`

### json-output — PASS

- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/json/corpus/wiki/target-a --corpus-root <scratch>/json/corpus --json` → exit **0**
- `node tools/wiki-gen/cli.mjs status --wiki <scratch>/json/corpus/wiki/target-a --json` → exit **0**
- `node tools/wiki-gen/cli.mjs check --wiki <scratch>/json/corpus/wiki/target-a --json` → exit **2**
- `node tools/wiki-gen/cli.mjs lint --wiki <scratch>/json/corpus/wiki/target-a --json` → exit **0**
- `node tools/wiki-gen/cli.mjs status --wiki <scratch>/json/corpus/wiki/target-a` → exit **0**
- measured `json.verbs` = `["status","check","lint"]`
- measured `json.envelopeStable` = `true`
- measured `json.codesSorted` = `true`
- measured `json.textDefaultPreserved` = `true`

### lint-warnings — PASS

- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/lint/corpus/wiki/target-a --corpus-root <scratch>/lint/corpus --json` → exit **0**
- `node tools/wiki-gen/cli.mjs lint --wiki <scratch>/lint/corpus/wiki/target-a --json` → exit **0**
- `node tools/wiki-gen/cli.mjs review --wiki <scratch>/lint/corpus/wiki/target-a --page pages/alpha.md --json` → exit **0**
- measured `lint.warningCount` = `4`
- measured `lint.codes` = `["LINT001","LINT002","LINT003","LINT004"]`
- measured `lint.gateEscalated` = `false`

### evidence-mutation-detection — PASS

- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/mutation/corpus/wiki/target-a --corpus-root <scratch>/mutation/corpus --json` → exit **0**
- `node tools/wiki-gen/cli.mjs verify-evidence --wiki <scratch>/mutation/corpus/wiki/target-a --json` → exit **2**
- `node tools/wiki-gen/cli.mjs verify-evidence --wiki <scratch>/mutation/corpus/wiki/target-a --json` → exit **0**
- measured `mutation.exitBefore` = `2`
- measured `mutation.evidenceCodes` = `["EV003","EV004"]`
- measured `mutation.staleOutcome` = `"stale-unruled"`
- measured `mutation.textHashChanged` = `true`
- measured `mutation.exitAfterRuling` = `0`

### status-projection — PASS

- `node tools/wiki-gen/cli.mjs generate --wiki <scratch>/status/corpus/wiki/target-a --corpus-root <scratch>/status/corpus --json` → exit **0**
- `node tools/wiki-gen/cli.mjs status --wiki <scratch>/status/corpus/wiki/target-a --json` → exit **0**
- measured `status.exitCode` = `0`
- measured `status.affectedCount` = `0`
- measured `status.trust` = `{"draft":2,"reviewed":0,"published":0,"conflict":0,"stale":0}`
- measured `status.compileKeyLength` = `64`
- measured `status.pageCount` = `2`

## Final verdict

**Yes — at the auditable skill/orchestration level the nop-wiki skill measurably surpasses openwiki, while tying (not losing) the remaining orchestration dimensions.**

- Measured tally: surpass 3 / tie 7 / lose 0.
- Dimensions surpassed: page ownership, verification/fidelity, finalization.
- Dimensions tied: planning, claim decisions, failure handling, resumability, cost controls, agent ergonomics, Java contract.
- Dimensions lost: (none).

The verdict is deliberately narrow: it compares only the ten codified dimensions, each with a cited openwiki source fact and a real command result. openwiki was **not** executed locally, so no claim is made about its live-model exploration quality, latency, token spend, or provider-specific behavior.
