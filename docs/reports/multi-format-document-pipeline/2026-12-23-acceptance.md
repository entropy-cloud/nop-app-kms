# Multi-Format Document Pipeline Acceptance Record

- Date: 2026-12-23
- Work item: `M4-WI24` (final end-to-end acceptance and completion report)
- Plan: `docs/plans/multi-format-document-pipeline/2026-12-23-1640-wi24-final-acceptance-plan.md`
- Owner docs: `docs/architecture/ingest-pipeline.md`, `docs/architecture/pdf-pipeline-service.md`, `docs/architecture/knowledge-query.md`
- Drill: `tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs` (harness), `multi-format-drill.test.mjs` (fast subset), `fake-model-server.mjs` (model stub), `wi24-profile.template.yaml` (pinned ingest profile)

## Environment

| Fact | Value |
| --- | --- |
| Host | macOS (darwin), arm64, this machine |
| Node | `v25.3.0` |
| Repository | `/Volumes/data2/app/nop-app-kms` |
| nop-cli | `nop-cli 2.0` (`/Users/abc/.nop/cli/bin/nop-cli`) |
| Java | OpenJDK `26.0.1` (Zulu 26.30+11, `JAVA_HOME` from the environment) |
| Ingest CLI | `tools/ingest-pipeline/cli.mjs` (the real pipeline; `PDF_PIPELINE_INGEST_CLI`) |
| Model endpoints | local dual-route fake server on an ephemeral loopback port (`POST /v1/systemone`, `POST /v1/chat/completions`) |
| Ingest profile | `wi24-profile.template.yaml` registered as `wi24-acceptance`: `run.intelligence: mechanical`, `pipeline.structure.source: outline`, `pipeline.naming.enabled: false`, `retrieval.index: false`, every `models.*.endpoint` = the fake server |
| Service | `tools/pdf-pipeline/server.mjs serve --port 0`, temp data root, loopback, no auth |
| PDF | already accepted by `docs/reports/pdf-pipeline-service/2026-12-22-acceptance.md` - recorded here as `skipped(accepted-by-2026-12-22-report)` |

Every analyzed root, index root and data root is a temp directory. The real `analyzed/` corpus and the real query index were not written.

## What Was Run

### Full drill

```text
MULTI_FORMAT_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs --report /tmp/wi24-report.json
```

Exit 0, 26,734 ms. 12 rows: 11 converted, 1 refused, plus the retrieval row. The machine-readable report is `/tmp/wi24-report.json`; per-row evidence is under `/tmp/wi24-evidence/`.

Each converted row is one raw upload through the REST service (`?profile=wi24-acceptance&until=S5`), a wait, a ZIP download (`X-Content-Sha256` equals the downloaded bytes), and an inspection of the unpacked workdir. A row passes only when the job `succeeded`, `conversion/full.md` equals the WI21 golden after the WI21 normalization, `outline.yaml` and `assets/manifest.yaml` equal their goldens as canonical JSON, every manifest asset exists in the ZIP with its recorded sha256/bytes, the outline entry count equals the golden, `summary.md` is non-empty, and the `document.yaml` projection (`doc`, `source-format`, `converter`, `assets.count`, `summary-md` length) is non-null and consistent. The pptx row is judged by the Mermaid predicate (S5) plus a separate `--until S2` job whose `conversion/full.md` equals the golden.

### Per-row outcomes

| Row | Outcome | HTTP | Outline entries | Assets | Summary chars | Converter | Mermaid |
| --- | --- | --- | --- | --- | --- | --- | --- |
| docx/requirements | converted | 202 | 20 | 0 | 1961 | nop-cli 2.0 | absent |
| pptx/crop-to-0 | converted | 202 | 3 | 1 | 922 | nop-cli 2.0 | present, parseable, fence matches, source linked |
| xlsx/nop-file-orm | converted | 202 | 5 | 0 | 2668 | nop-cli 2.0 | absent |
| doc/47304 | converted | 202 | 0 | 0 | 254 | word-extractor 1.0.4 | absent |
| xls/48325 | converted | 202 | 1 | 0 | 223 | xlsx 0.18.5 | absent |
| ppt/text-shapes | converted | 202 | 1 | 0 | 311 | ppt-to-text 1.0.1 | absent |
| odt/character-styles | converted | 202 | 12 | 0 | 832 | officeparser 8.4.1 | absent |
| ods/test-spreadsheet | converted | 202 | 9 | 0 | 4840 | officeparser 8.4.1 | absent |
| odp/test-presentation | converted | 202 | 15 | 0 | 3639 | officeparser 8.4.1 | absent |
| rtf/tracked-changes | converted | 202 | 1 | 0 | 552 | officeparser 8.4.1 | absent |
| md/custom-dsl | converted | 202 | 16 | 0 | 1134 | identity 1 | absent |
| html/flex-layout | refused | 415 `invalid-content-type` | - | - | - | - | - |

`doc/47304` records zero outline entries because its WI21 golden outline is empty (a one-line document with no headings); exact golden equality is the proof, and the non-empty predicate applies to every row whose golden has entries. The retrieval row's docx upload carries `target=office-sample` so the fixed `--target office-sample` index command is self-consistent.

The pptx row in detail: the `.mmd` artifact exists under `images/converted/`, `mermaid.parse` accepts it, every embedded `mermaid` fence in `conversion/full.md` equals the `.mmd` payload, the `[source image](media/image1.png)` link is present, and the S5 `full.md` equals the golden with the one image reference replaced by the expression block plus the source link. The separate `--until S2` job's `full.md` equals the golden exactly.

### Artifact hashes

sha256 of the downloaded artifacts (the `outline` and `manifest` columns hash the raw `outline.yaml` / `assets/manifest.yaml` bytes).

| Row | full.md | outline.yaml | assets/manifest.yaml |
| --- | --- | --- | --- |
| docx/requirements | `343342ee6e9d09bda25d0111cd93edf0ad48c6bf1b258f52e1855f052dd2e10d` | `fe5841fdfc8822c4e9ed12c2cd5016192a4b0ce1af99590bfc8a87a8446fe071` | `8914cfb4f335829067fe28edfe055b8917f6813719dbb82c99d1ac2f9e7b1714` |
| pptx/crop-to-0 | `e46dab4e2529a81603959de906c962a283a914ebd7658e077a71299591eca041` | `4179a4a13f7ff900aa5278f14a94ba10cb953f104b41789b1bbd04888ce91ca1` | `f437535037eb28a200dd8cc06eb1bd69c7547e4fc74a567a5ec9439ddb1db726` |
| xlsx/nop-file-orm | `f07f3e88131891a83e80c60445edee7e4fd8198b22a0235c85fe979b63367ac1` | `05f82f5f451a70f32e8455cc864c5a5cad9ccf3261ce0a47a69aec0b87f8a5a2` | `e738625054ba0071ebc2a3f9a36ee27f7e86982e22ffad0af6e5169fb1d1e203` |
| doc/47304 | `95ca2d64150941d269bec504a085d5254ad9c65308dfb5f248bc7d5ffb3be2e6` | `b2697670bd2de3f5520949939482048a1c86fe93f5e8a01f2e795235fba07d00` | `7d906124c7eda6886f7ce483416b59a9ae3bfd223525aed9209d1c5dd8d0424e` |
| xls/48325 | `7f378ef7e328ddf85324807e0f867b864f6a3407cddafbe6e41ff19a6f53d111` | `9805538e66dc090b4410dc5f42bfce2966f3a4bd848049dee257ec23bba22666` | `3a2d8fa2a86aba6063a55ad9a1b9b51fb053391f1261edd65bc496e9e1f21843` |
| ppt/text-shapes | `0672b763ab2f479a582cb27b61bb63bce986fd9d1bddc63314d67dd19555a790` | `dba62be1f7b1afdcc5c8f838e40d1f5cecb0da637e0ad8f909eef6274c000dd7` | `e3a73add2a259fd63ff0200e068d5592a0b8af1127364c80bbee23ba9959223d` |
| odt/character-styles | `14ff7bf694e80fe09e2872fc9cf2affae63804af4791cc9505798dfe1c51c7ef` | `acdcd8c90a320a754c4178d9967ecc78af659bf592d33b08ebb966485e7bc2c0` | `cb356360118ac3d8bb48797d496e4497bc8716a37e6237e6014e57d6448055e1` |
| ods/test-spreadsheet | `138c166aa860bec712dfd902ce782e2ff7920b802fec27db36f1fda01880cc02` | `66f40bacba68b0bbe1c8c56e5548bee4c5e4bcd605de1f2c8de20c5d2a56294c` | `ab383ae1d1d10161841f2c8f2cff1bb5381294f02537d2ce9bb5a08b0b7eb24f` |
| odp/test-presentation | `ea289c31a04b00f48aac04adff77bb1e4cf7d72b746bda4bc4505492443f06b2` | `79ff1df8895669d69fe420209b600b4b390daac4a8ceb01236833f07406ba052` | `73126080405ddf1b9246b72cbf57957a8d825042cc5d3b58651a44cbea664a9e` |
| rtf/tracked-changes | `917fe23e75d74f7cd424e4e9210128299df7adc4ce412c466ea9d5ee4bb87339` | `84ac0b90f14bc1d8c47bc0654c63593478efe81986c83c48bc1dd73b23f90bbc` | `ffa397d87c543bef6b3d67ad32242db8f7ae16c293cd74a9bc1ed170b4a1c17b` |
| md/custom-dsl | `559c92324e17608e034a7f634c6917f8ab3b2c0c59e21bfc5e7b9c1247ab9b91` | `0698691029251ab42f292147ffbb443be51ba70316b2dae79ad763b62b404654` | `5e44a6ab359991a877ff69c84192dca50ebd29de4685c4f998335fe20d411fb7` |

### Retrieval row

The drilled docx workdir is copied to `<temp>/office-sample` and indexed with the real query stack (trigram tokenizer, `embedding.adapter: none`):

```text
node tools/knowledge-query/index.ts --target office-sample --corpus <temp> --root <temp> --config <temp>/config.yaml
```

`docsIndexed: 1`, `freshnessScope: target`, `indexComplete: true`. The first chapter's sidecar title is the query, and the first 40 characters of its body (whitespace-normalized like the service's `hitSentence`) is the expected substring:

| Field | Value |
| --- | --- |
| q | `(preamble)` |
| doc | `office-sample` |
| chapter_file | `001-preamble.md` |
| text_snippet | `--- title: "(preamble)" source: full.md pages: n/a sha256: "01ba4719c80b" ---` |
| expected substring | `--- title: "(preamble)" source: full.md ` |
| results | 1 |
| source.chapter_file exists on disk | yes (asserted during the run) |

### Bound verification commands

| Key | Command | Result |
| --- | --- | --- |
| drill-test | `node --test tools/pdf-pipeline/tests/acceptance/multi-format-drill.test.mjs` | exit 0 (3/3 tests) |
| service-test | `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` | exit 0 (523 tests, 523 pass, 0 fail) |
| docs | `npm run check:docs` | exit 0 |

## Pre-Acceptance Finding

The first drill run (before this record) failed the `md/custom-dsl` row: the job exited 3 at `S4-images` with `asset set is not representable: format`, because the md identity manifest carries `format: md` while the Office manifest schema only accepted the Office formats - even though the owner doc says an empty asset list skips S4. The failure was held, registered as a successor, and fixed under WI25 (`fix(ingest): accept the md identity manifest in the asset registry`, commit `fee6509`) before this acceptance run. The `md` row now converts (16 outline entries, 1134 summary characters, identity converter).

## What Was Proved

- Every registered non-PDF format (`docx`, `pptx`, `xlsx`, `doc`, `xls`, `ppt`, `odt`, `ods`, `odp`, `rtf`, `md`) goes through the real service (upload -> wait -> ZIP -> artifact inspection) with a real converter and a pinned profile, and its canonical artifacts match the committed WI21 goldens. The one nuance: pptx's S5 `full.md` is the golden with its single image reference expressed as Mermaid (judged by the Mermaid predicate), while its `--until S2` job's `full.md`, its `outline.yaml` and its `assets/manifest.yaml` equal the goldens.
- `html` is refused at REST intake with 415 `invalid-content-type`.
- The pptx Mermaid expression is real: the artifact parses, the embedded fence matches it, and the source link survives.
- A drilled Office workdir is indexable and queryable: `search()` returns the chapter chunk with the expected evidence text and an existing chapter file.

## What Was Not Run (Scope Caveats)

| Not run | Why |
| --- | --- |
| Real external model endpoints | The drill uses the local dual-route fake server so it is reproducible and offline. The converters, the service and the retrieval stack are real; the model answers are pinned. Reopening trigger: a production-endpoint acceptance run. |
| The PDF row | Already accepted by the 2026-12-22 record; the 3-page probe halts at S1, so a PDF row would add a flaky dependency without new evidence. |
| `conversion/full.html` inspection | The service source adapter never passes `htmlPath`, so the service workdir contract does not produce it; the xlsx shtml golden covers the engine's HTML separately. |
| S6 acceptance | The drill stops at S5: S6 needs an `acceptance.yaml` it does not author, so a full run would be a designed halt rather than a conversion result. |
| Performance, multi-host deployment, containerization | Out of scope for this work item. |

## Residual Risks

- The model answers are pinned by the fake server; a real model could express the pptx image differently (the predicate checks the expression mechanics, not model quality).
- The retrieval evidence is the first chapter's frontmatter-like body, so the hit proves retrieval plumbing rather than semantic ranking quality.
- The corpus fixtures are small samples; they are the committed, reviewed baseline, not a full customer-material sweep.
- `doc/47304`'s outline is empty by golden; consumers that require outline entries must treat an empty outline as valid for heading-less documents.

## Roadmap Verdict

All 12 acceptance rows and the retrieval row pass on the final tree. WI24 is accepted-pending-tick: after the coordinator ticks `M4-WI24`, `node tools/plan-status.mjs --roadmap docs/roadmaps/multi-format-document-pipeline-roadmap.md` must report ALL COMPLETE, and the program's completion summary is recorded in the 2026-12-23 dev log.
