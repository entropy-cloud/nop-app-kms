# Knowledge Query Service

Owner doc for `packages/kms-search/`: the AI-facing knowledge-base consumption layer. It turns registered document libraries into a provenance-preserving retrieval and analysis surface for AI agents and a search-engine-like console for human readers.

## Product Frame

The service is a knowledge base for two audiences:

- **AI agents** call versioned REST `/v1` or MCP tools to search, read chapters, navigate the concept graph, and run cited deep analysis.
- **Human readers** use the console to run faceted searches, filter by library and document class, open documents, follow citations, and inspect the explanation trace.

The source documents remain authoritative. The query index is a disposable projection rebuilt from registered storage providers.

## Architecture

```text
REST /v1 ──┐
MCP ───────┼→ Query Engine → Query Pipeline → SQLite index (disposable)
Console ───┘        │
                    ├→ Query Understanding (glossary / bilingual / graph)
                    ├→ Recall channels (FTS / vector / graph / decision model)
                    ├→ Fusion + Rerank + Diversify
                    └→ Provenance + Citations

AI Analysis ────────→ Analysis Providers (deterministic / langgraph / sequential / decision model)
                          │
Library Registry ────────→ Storage Providers (filesystem / virtual FS / object store)
                          └→ Corpus Layouts (analyzed-pipeline-v1 / future)
```

- Runtime: Node.js ESM TypeScript, installed and orchestrated with pnpm; no server framework; the service embeds its HTTP listener.
- Frontend: React 19 + Vite + TypeScript console, aligned with the `nop-chaos-flux` baseline (`~/app/nop-chaos-flux`): pnpm workspace, React 19 as the only supported React version, and framework-independent query logic with React as the rendering host. The alignment contract is recorded in `docs/references/chaos-flux-alignment.md`.
- Index: one SQLite index per registered subdomain (`index-data/<library>/kb.sqlite`, with the default library keeping `index-data/kb.sqlite`) with FTS5, vector mapping tables, and index metadata; disposable and rebuildable.
- State authority: the registered storage provider (today the `analyzed/` workdir layout).
- Deterministic judgment stays in the retrieval service; LLM and decision-model calls are explicit, budgeted, and degradable.
- Versioning: the first server version is TypeScript; a later version uses Java. REST/MCP wire contracts, configuration schemas, and provider seams are language-neutral so the server can be replaced without changing clients.
- Chunking: oversized chapters split preferentially on markdown headings, then blank lines, then sentences (zero-width boundary regexes preserve source bytes), then words/spaces, with a 10% overlap hard-split only as the last resort. Sub-section heading paths are carried in `breadcrumb` for reranking and embeddings. The chunk-kind inventory lives in `packages/kms-search/src/kinds.ts` and is the single registry behind the `/search` kind gate and config validation: `text`, `image-text`, `structure`, `table-row`, `question-view`, `claim`, the opt-in `wiki` kind for published wiki pages, and the package-chunk kinds produced by the real index walkers — `annotation`, `orm-entity`, `model-artifact`, `config-key`, `dictionary`, `voucher-template`, `assembly-bean`, `xlib-tag`, `biz-action`, `runtime-summary`, `runtime-page`, `runtime-finding`. Package kinds are retrievable and filterable through `/search` with an explicit `kinds=` request; the default kinds stay `[text, image-text]` (+ `table-row` when the tables surface is enabled).
- Evaluation and observability: `packages/kms-search/src/metrics.ts` is a dependency-free metric registry (`hit_rate`/`mrr`/`precision`/`recall`/`ap`/`ndcg` + `answer_anchor_coverage`) exposed through `NopKmsSearchApi__evaluate`. Canonical RPC emits W3C-compatible `traceId`/`spanId`/`traceparent` in the optional `debug` DTO and in structured logs, so a future Java implementation can emit the same trace context.
- Extensions (owned by `docs/design/kms-improvement-design.md`): the opt-in `claim` chunk kind, the library-scoped `__claims` operation and the library-scoped `__lineage` operation are delivered. The opt-in `wiki` chunk kind is delivered for published wiki pages: a library enabling `features.wiki` indexes only pages whose trust is `published` and whose `chapterFile` resolves through a genuine evidence anchor; drafts never enter the index. Graph proposals are published into the existing curated concept map with `graph.ts`-compatible DTOs; runtime telemetry outside the disposable index root is delivered. The thin `StorePort` seam described in Index Projection is in place.

### Outbound Egress Policy

Three outbound channels can carry query text or document bodies: `deepsearch.provider['base-url']` (`/v1/chat/completions`), `embedding.endpoint` (`/v1/embeddings`), and `search.rerank.endpoint` (`/v1/rerank`). `packages/kms-search/src/deepsearch/netgate.ts` owns one shared decision for all three: `assertEgressPolicy(config)` validates the raw host text of every configured channel with `isIpLiteralHost`, and `deepsearch.provider['allow-remote-endpoint']` is the single explicit switch that admits named hosts alongside a data-egress decision record. `config.default.yaml` binds every channel to `http://127.0.0.1:8091` with `allow-remote-endpoint: false`, so the default configuration has no unauthorized domain egress; `search.rerank.adapter: none` sends nothing at all.

The decision is static — a hostname stays off-policy even while `deepsearch.enabled` is false — and layered: `ServiceState.open` asserts it before any embedder, LLM client or probe is constructed, `createLlmClient` rechecks, and `createEmbedder` plus the `crossEncoderRerank` path call `assertEgressEndpoint` for their own channel. An off-policy rerank endpoint degrades to the deterministic composite instead of POSTing. The IP-literal rejection algorithm (encoded IPv4, IPv4-mapped IPv6, NAT64/6to4, scoped IPv6) is unchanged, and the LLM client keeps `redirect: 'manual'`.

### Telemetry

Runtime events and cost rows live outside the disposable index root: `telemetry/<library>/events.jsonl` and `telemetry/<library>/cost.jsonl` carry the durable `TelemetryEvent` / `TelemetryCost` shapes, with tokens derived as `ceil(chars/4)`, JSON-aware redaction, and `cost:<digest>` replay dedupe re-checked against active and rotated files before every append. `NopKmsSearchApi__events` / `__cost` expose only these query-ledger streams.

Wiki generation writes a separate cost stream, `telemetry/<library>/wiki-cost.jsonl`, from `tools/wiki-gen/lib/telemetry.mjs` on operator `generate` and `publish` runs. Its rows use the same `TelemetryCost` shape (no `id`), the same `ceil(chars/4)` derivation, the same redaction gate and the same `cost:<digest>` replay rule; the contract is implemented locally with Node builtins because cross-package source imports are forbidden. The generator stream never writes the query ledger and does not change the CLI output contract. The read-only wiki surface (`NopKmsWikiApi__pages` / `__page` / `__wikiStatus` and MCP `wiki_page` / `wiki_claims` / `wiki_status`) is described in `docs/design/wiki-generation-design.md` §Interfaces.

## Library Registry

A **library** is a named, registered document collection. Each library record carries:

| Field | Meaning |
| --- | --- |
| `id` | stable machine identifier |
| `name` | human label |
| `storage` | provider id plus provider-specific location |
| `layout` | corpus layout plugin id |
| `profile` | default query/analysis option profile |
| `access` | reader scopes and library-visibility policy |
| `index` | index file path plus optional build id (state and failures reported at query time) |
| `features` | optional capability opt-ins: `claims` (boolean, default off) enables claim chunks and claim indexing for that library; `wiki` (boolean, default off) enables published wiki-page chunks for that library; `entryCondition` records the operator policy note (two manual versions or fact-level stale detection) justifying an opt-in |

`features.claims` and `features.wiki` are strictly opt-in: libraries that omit them keep text/image-text/structure/question-view chunks byte-identically. Enabling either without an `entryCondition` note logs a warning; the registry validates that only the declared keys are present. Index-time flag plumbing binds the opt-in to the exact corpus root being indexed, so a wiki opt-in on one library never leaks chunks into another library's index.

The registry is the routing authority for queries: a request names exactly one library and can never widen into another library's scope. This is a deliberate narrowing of the earlier 'set of libraries' wording; federation is deferred. Registry definitions start as versioned YAML; the database-backed registry is the migration target.

A **database-backed accounts registry** is available alongside the YAML library registry: `server.registry-db` points at a SQLite file (`packages/kms-search/src/registry-db.ts`, Drizzle over the built-in `node:sqlite`) whose tables mirror nop-auth (`nop_auth_user`, `nop_auth_role`, `nop_auth_user_role`, `nop_auth_dept`, `nop_auth_session`, `nop_auth_login_attempt`). Passwords are BCrypt `$2a$` hashes (Nop's encoder variant); access and refresh tokens are random, returned once and stored SHA-256 hashed with their expiry namespaced in `NopAuthSession.cacheData`. Sessions carry the login device/OS/app/address columns, logout marking keeps rows as session logs, and login lockout is a fixed window in `NopAuthLoginAttempt`. The canonical surface is `/r/{BizObj}__{method}` (`LoginApi__*`, `NopAuthUser__*`, `NopAuthUserRole__*`) returning `ApiResponse`; there is no separate admin HTTP adapter. Scopes derive from roles: every authenticated principal gets `search`, `deepsearch`, `graph`, `domain`, and the `admin` role adds `admin`; config `auth-tokens` keep their explicit scopes. Contract owner: `docs/design/library-registry-and-access-design.md`; role summary: `docs/design/roles-and-permissions.md`.

The same registry holds the KMS-only `NopKmsLibrary`, `NopKmsLibraryMember` and `NopKmsApiToken` entities (`nop_kms_*` tables): a library row carries the root/corpus/index/telemetry paths plus `accessDefault`, a member row overrides that default per user, and machine tokens store only the SHA-256 hash of a plaintext returned once at mint. A library with a row resolves access as admin → member level → YAML readers/departments → `accessDefault`, while `status=0` denies every caller including admin; libraries without a row keep the YAML `access` policy. `NopKmsLibrary__importFromYaml` migrates the YAML entries idempotently without deleting anything. The `/r/` gate accepts a session access token or a machine token (hashed, unexpired, unrevoked; a user-owned token also enforces its owner's account state), and the `NopKms*` management operations require the `admin` scope.

`ServiceState.registry` is loaded from `config.libraries` (a versioned YAML path resolved against the package directory) or synthesized as the built-in single-library `default` registry. `ServiceState.storeFor(id)` returns the already-open `state.store` for the default library and lazily opens a read-only `Store` from the library's `index.path` for a named library, caching it and closing it at shutdown. Named libraries bind `index-data/<library>/kb.sqlite`; the default library deliberately keeps `config.index.root/kb.sqlite` (today `index-data/kb.sqlite`) to preserve the frozen index contract — the `index-data/<library>/kb.sqlite` rule applies to named libraries only. Store-touching canonical operations resolve `library` (absent means the registry default), search and hydrate from that store, and read chapter text from that library's corpus path. A registered library whose index file is absent reports `indexReady: false` from `__libraries` and yields `503 index-not-ready`; a request never falls back to the default store.

## Storage Abstraction

`StorageProvider` is the seam between the query service and the document source:

```ts
interface StorageProvider {
  readonly id: string;
  resolve(path: string): Promise<StoredPath>;
  stat(path: string): Promise<StorageStat>;
  read(path: string): Promise<Buffer>;
  readText(path: string): Promise<string>;
  list(dir: string): Promise<StorageEntry[]>;
  watch?(path: string, onEvent: (event: StorageEvent) => void): WatchHandle;
  identity(path: string): Promise<string>; // content hash or etag
}
```

Providers:

- `FileSystemProvider` — the current `analyzed/` tree and arbitrary local directories.
- `VirtualFsProvider` — a database-backed virtual filesystem; the target for storing uploaded or generated documents without a physical tree.
- Future: object-storage and read-only snapshot providers.

`CorpusLayout` turns a provider into documents and parts. The current `analyzed-pipeline-v1` layout knows `state.yaml`, `split/chapters/*.yaml` sidecars, chapter Markdown, image references, data tables, and structure artifacts. A layout plugin exposes:

```ts
interface CorpusLayout {
  readonly id: string;
  listDocuments(provider: StorageProvider, root: string): AsyncGenerator<LayoutDocument>;
  readDocumentParts(provider: StorageProvider, doc: LayoutDocument): Promise<DocumentParts>;
  isComplete(doc: LayoutDocument): boolean;
}
```

The query service never assumes a physical path layout. It reads through the provider and enumerates through the layout.

### Model Package Walker (M-K5)

Indexing the `analyzed/` corpus runs two walkers side by side (dual-walker confluence in `index.ts`):

- `walkDocs(root)` — unchanged contract: yields directories carrying a `state.yaml` with pipeline `analyzed-pipeline-v1` and S5 done/skipped; never descends into a document root; half-built dirs skip naturally.
- `walkPackages(root)` (M-K5, `packages/kms-search/src/walk.ts`) — yields directories carrying a `manifest.json` with `pipeline: "model-package-v1"` (e.g. `analyzed/erp-annotations`, produced by `tools/ingest-annotations.mjs`). Recognition and descent rules mirror the document walker: a package root is never descended into; a manifest-less half-built dir (or invalid JSON) skips naturally. A `manifest.json` without the `model-package-v1` pipeline id is not a package root.

Confluence semantics: each annotation record in a package's `annotations.json` becomes exactly one FTS5 chunk (`kind: 'annotation'`, projection in `packages/kms-search/src/walk.ts` (annotationChunk)) — text body = content + anchors + provenance; anchors stay machine-filterable in `keywords` (`featureId=X` / `entity=X` / `stateId=X` / `review:<status>` tokens), `breadcrumb` carries `[erp-annotations, source.file]`. A package whose `annotations.json` is missing or corrupt increments the `packages.failed` counter and forces `indexComplete: false` (same convention as a failed document); a `--target` run names a document target and skips the package sweep. Package targets whose dir vanishes or loses its manifest are dropped like stale docs. The retrieval, rerank, and governance chains are untouched.

#### packageKind dispatch (M-K5b)

The chunk projection is no longer annotation-specific. `index.ts` dispatches on the new additive manifest field `packageKind` (missing → `'annotations'`, so the M-K5 annotation package is byte-compat):

- `annotations` — the M-K5 path above, byte-unchanged (`docClass: 'annotation'`).
- `orm` (`analyzed/erp-orm`, `tools/ingest-orm.mjs` 1.1.0+) — one orm entity = one chunk (`kind: 'orm-entity'`, `ormEntityChunk`); text carries field/dict-binding/relation summaries; keywords carry entity full/short name + module + table; `breadcrumb` `[erp-orm, <module>.json]`.
- `model` (`analyzed/erp-model`, `tools/ingest-model.mjs` 1.1.0+) — one entityArtifact (meta/view/biz triple) = one chunk (`kind: 'model-artifact'`, `modelArtifactChunk`); MC findings are NOT one-chunk-each — they are aggregated per entity (`mcAggregateByEntity` over `consistency-report.json`) and ride inside the artifact chunk text as a `model-consistency: N finding(s), top codes: ...` line. Chunk counts: ≈481 orm-entity + 368 model-artifact.
- `config` (`analyzed/erp-config`, `tools/ingest-config.mjs` 1.0.0) — the configuration surface: one chunk per config key (`kind: 'config-key'`), per dictionary (`kind: 'dictionary'`) and per voucher template entity (`kind: 'voucher-template'`), projected by `packages/kms-search/src/config-corpus.ts`; keywords carry `key=` plus every distinct `module=` / `source=`, `dict=` + `orm-refs=<n>`, or `entity=`. `docClass: 'config'`, and the stale-package class list includes it.
- `assembly` (`analyzed/erp-assembly`, `tools/ingest-assembly.mjs` 1.0.0) — the assembly surface: one chunk per bean (`kind: 'assembly-bean'`), per xlib tag (`kind: 'xlib-tag'`) and per declared biz action (`kind: 'biz-action'`), projected by `packages/kms-search/src/assembly-corpus.ts`; keywords carry `bean=` / `class=` / `interface=` / `file=` / `depends-on=` / `action=`, `xlib=` / `attr=`, or `entity=` / `kind=` / `assembly=`, and every assembly point keeps its `confidence=measured|heuristic` label in the text. `docClass: 'assembly'`, and the stale-package class list includes it.
- `runtime` (`pipeline: runtime-capture-v1` capture workdirs, `packageKind: runtime`) — the runtime capture surface, projected by `packages/kms-search/src/runtime-corpus.ts` (`runtimePackageChunks`): one `runtime-summary` chunk per capture, one `runtime-page` chunk per sitemap page resource, and `runtime-finding` chunks for source failures, module mismatches, unresolved sources, validation error codes, auth-profile and i18n-delta findings, each with its JSON-path backlink. The indexer walks both pipelines (`model-package-v1` + `runtime-capture-v1`) in one sweep; a capture with failed pages stays indexed but reports `packages.failed` (index incomplete), and a quarantined secret match aborts the package. `docClass: 'runtime'`, and the stale-package class list includes it.
- Missing/corrupt per-module JSONs → `packages.failed` (same incomplete semantics); a missing `consistency-report.json` degrades to empty aggregates; an unknown `packageKind` fails the package.

MC backlink attribution (checker 1.3.0): `mcAggregateByEntity` folds a finding into the chunk of the entity named by a backlink's `entity` field, across every keyed check. MC-06 (ORM↔FSM) findings carry an `orm-field` backlink with the ORM entity name, so FSM value-domain findings ride that entity's `model-artifact` chunk exactly like MC-01..05. MC-07 (module DAG), MC-08 (BOM) and MC-09 (voucher template balance) backlinks name a pom/biz module pair, a BOM id/line number, or a voucher-template/voucher-template-line id and carry no `entity`: they stay in `consistency-report.json` (and in the per-check coverage) but are deliberately not attributed to an entity chunk. MC-09 backlinks are `{surface: 'voucher-template' | 'voucher-template-line', id}` and carry no `file` either, so the findings-ingest CLI's `vfs:<file>` anchor convention has no anchor for them; they are read from the consistency report instead of becoming vfs-anchored knowledge objects.

Both ingest manifests also carry an honest package-level `chunkEstimate` (orm: entity count; model: entityArtifact count) — informational, not consumed by the walker.

#### Config Surface Package (C1-WI5)

`analyzed/erp-config/` is produced by `tools/ingest-config.mjs` from the read-only erp checkout (`--input`, default `/Volumes/data2/app/nop-app-erp`) and declares `pipeline: model-package-v1`, `packageKind: config`:

- **Files**: `manifest.json`, `config-keys.json` (`keys[]` plus shape-only `candidates[]`), `dictionaries.json`, `voucher-templates.json` (`balanceInputs` + `templates[]`), `indexes.json` (`keyToFile`, `dictToOrmRefs`, `entityToFields`, `consumerToKeys`). Re-run: `node tools/ingest-config.mjs --input <erp-root> --output analyzed/erp-config --verify`.
- **Config key grammar**: a string literal is a key only when it matches `^erp[.-][a-z0-9]+(?:[.-][a-z0-9]+)*$` AND is at least one of: a `String <FIELD> = "erp-..."` declaration, an argument of a config read (`getConfig`, `ConfigHelper.*`, `NopSysVariable*`, `AppConfig.var`, `AppConfig.getConfigProvider`), or an `application.yaml` leaf key (main source scope only for the yaml channel). Leaf keys of main-source `application.yaml` files land in each key record's `applicationDefaults[]`; leaf keys of `src/test/` `application.yaml` files land only in `testOverrides[]` — never in defaults and never in the key count, since a test override is not an application default. A key-shaped test-yaml leaf with no matching key is counted in `totals.yamlTestOverrides` and diagnosed (`test-yaml-override-without-key`), never faked as a key. Dot-form (`erp.`) constants count only when the field name starts with `CONFIG_` or `CFG_` (the holder convention is the guard, not the value shape); `erp.err.*` strings are a separate error-code bucket that is counted in `config-keys.json` (`errorCodes.count`) and never becomes a key or a candidate, while other unclassified dot-form literals stay ordinary candidates. `totals.keys` is the union of those sources, with `constants` / `configReads` / `yamlKeys` recorded separately; shape-matching literals outside every source stay candidates with file:line and never enter the key count. Measured on the 2026-12-22 checkout: 433 keys (432 constant, 376 config-read, 0 yaml), 48 candidates, 861 distinct `erp.err.*` error codes, 300 dictionaries, 293 distinct `ext:dict` targets over the pinned ORM model set, 2 voucher template entities with 31 fields.
- **Declarations and consumers**: every key record carries `declarations[]` (file:line, holder class, prefix, kind, default value, immediately preceding Javadoc or `//` comment with style and line range, `sourceScope: main|test`) and `consumers[]` (file:line, nearest class/method symbol, `via: constant|literal|use`, additive `method` — the nearest preceding method-signature name, omitted when the use site is outside any method body — and additive `role`: `Processor | Job | accessor | other`, classified by class/method name suffixes and the package path with `roleBasis: 'heuristic'`, no Java semantic parsing). Defaults associate only within the same holder class and file, trying `<X>_DEFAULT` (after stripping `CONFIG_`/`CFG_`) and `DEFAULT_<X>`; more than one candidate is an `ambiguous-default` diagnostic, never a pick.
- **Zero-consumer check**: `node tools/check-config-keys.mjs [--data analyzed/erp-config] [--source <erp-root>] [--json] [--report <file>]` is read-only (it never writes the data plane and `--report` refuses `analyzed/` paths). It classifies every key with an empty `consumers[]` into candidate buckets — `dead-key` (no occurrence in Java outside the declaration line and none in non-Java files), `non-java-consumer` (none in Java outside the declaration but present in yaml/xml resource files), `inline-read` (occurrences in Java outside the declaration) — each with evidence lines. All three buckets are candidates, not verdicts: the tool never auto-adjudicates a key as dead; human finding rulings belong to the convergence-attributed list. Key strings match at word boundaries to avoid prefix false hits.
- **ORM source set**: only `module-<x>/model/app-erp-<x>.orm.xml`. `_vfs/**/orm/*.orm.xml` copies are not read and their count is recorded as a diagnostic (`orm-source-excluded`). `ext:dict` targets matching no ingested dictionary (external platform dicts such as `wf/approve-status`) and dictionaries with no ORM reference are diagnostics, not errors: there is no allowlist and an external dict is never faked as a package record.
- **Severity and `--verify`**: `error` (exit 1, the package is still written with `status: violations`) covers unparseable or missing required JSON, duplicate record ids, dangling in-package index references and manifest hash mismatches; every measured-but-suspicious finding is a `diagnostic` (exit 0). `--verify` re-reads only the written package and never the erp checkout: exit 0 = no error, 1 = error, 2 = usage/IO.
- **Retrievability boundary**: config-key, dictionary and voucher-template chunks are indexed and embedded like every other package chunk, and their kinds are registered in `packages/kms-search/src/kinds.ts`, so `/search` reaches them with an explicit `kinds=` request; the default kinds stay `[text, image-text]`, so default searches do not surface them.

#### Assembly Surface Package (C1-WI6)

`analyzed/erp-assembly/` is produced by `tools/ingest-assembly.mjs` from the read-only erp checkout (`--input`, default `/Volumes/data2/app/nop-app-erp`) and declares `pipeline: model-package-v1`, `packageKind: assembly`:

- **Files**: `manifest.json`, `beans.json` (file-grouped bean declarations with `xextends`/`imports`/`sourceScope`), `xlib.json`, `tasks.json`, `actions.json` (`actions[]` plus `byEntity{}` for every entity), `indexes.json` (`entityToBeans`, `actionToBeans`, `beanToDependents`, `interfaceToImpls`, `beanIdToDeclarations`, `entityGeneration`). Re-run: `node tools/ingest-assembly.mjs --input <erp-root> --output analyzed/erp-assembly --verify`.
- **Beans surface**: every `*.beans.xml` outside `target/`/`_dump/` is read and all descendants of `<beans>` are walked (not only direct children), so anonymous nested beans are kept with the synthetic id `anonymous:<file>:<line>`. Cross-file duplicate bean ids keep every declaration (diagnostic with all file:line; the erp checkout duplicates up to 10 times). Every bean record carries id/anonymous/class/iocType/iocTypeExpression/primary/lazyInit/parent/properties/line, and each file records its root `x:extends` and imports with `sourceScope: main|test`.
- **Reference resolution**: `super` → `base-layer`, `/nop/` → `platform`, a relative resource → `resolved` or `missing`, any other absolute → `external`. Relative resources resolve in the **VFS namespace**, not the physical checkout: the erp modules each contribute a slice of one `_vfs/` tree, so `erp/aps/beans/_dao.beans.xml` is provided by `module-aps/erp-aps-dao` while the importing file lives under `module-aps/erp-aps-service`. VFS resolution is many-to-one (delta/test copies share a path), so every provider is recorded in `targetFiles`. All four classes are diagnostics (exit 0); only `missing` signals a broken link.
- **xlib and task surfaces**: one record per xlib tag with its description and attrs (`required="true"` maps to `mandatory`); `<source>` scripts are never read. `task.xml` is collected when present; the erp checkout has none, so `tasks.json` is `{files: [], entries: [], note: 'task-orchestration-absent'}` and no task chunk is produced.
- **Action identity and joins**: the canonical entity is the xbiz path segment `.../model/<Entity>/`, and `entityFqcn` comes from `entityName="app.erp.X.dao.entity.<Entity>"`; a short-name mismatch is an `entity-identity-conflict` diagnostic while the path value stays canonical. `x:extends` is followed inside the collected xbiz set (recursive, cycle-safe); an outside target is an `external-xbiz-extends` diagnostic. Joins are exact and dot-boundary anchored, so `ErpAstAsset` never joins `ErpAstAssetCategory`. `bizObjName` property matches are `measured`; `proxy-bean-id`, `biz-model-class` and `biz-interface` (the bean declaring the interface, never the interface string) are `heuristic`. Every edge carries `epistemic` and `matchKind`, and `actionToBeans` adds a heuristic one-hop of a direct bean's interfaces/dependencies on top of the labelled direct points. `interfaceToImpls` matches an `Impl` class simple name to the interface it names and is empty on the erp checkout (no declared interface has such an impl) — an honest result, not a navigation promise.
- **Measured on the 2026-12-22 checkout**: 103 beans files (59 main / 44 test), 1678 bean declarations (5 anonymous), 430 properties, 38 imports (all resolved), 38 root `x:extends` (19 base-layer + 19 platform), 772 `ioc:type` (394 `@` expressions), 3 xlib files / 15 tags / 0 descriptions, 736 xbiz files / 368 entities / 220 declared actions over 44 entities (24 distinct kind:name), 1479 entity→bean edges, 220 action→bean keys (all with at least one direct point) and 15 dependency edges.
- **Severity and `--verify`**: `error` (exit 1, the package is still written with `status: violations`) covers unparseable or missing required JSON, a duplicate record id within one file, dangling in-package index references and manifest hash mismatches; measured-but-suspicious findings (cross-file duplicate bean ids, anonymous beans, references, empty action entity, entity identity conflicts, external xbiz extends, heuristic join misses) are diagnostics (exit 0). `--verify` re-reads only the written package and never the erp checkout: exit 0 = no error, 1 = error, 2 = usage/IO.
- **Retrievability boundary**: assembly-bean, xlib-tag and biz-action chunks are indexed and embedded like every other package chunk, and their kinds are registered in `packages/kms-search/src/kinds.ts`, so `/search` reaches them with an explicit `kinds=` request; the default kinds stay `[text, image-text]`. Consumers that need the join tables read the package's `indexes.json` directly from the data plane.

#### Code Graph Data Plane (nop-code export; analysis-input, not a walker package)

`analyzed/erp-codegraph/` is produced by `tools/ingest-code-export.mjs` from a nop-code CLI split export (`format=nop-code-export`, `formatVersion=1`) of the erp checkout. It is an offline analysis input in the same role as `check-reports/` — it declares no `model-package-v1` manifest and is not walked into the query index. Files: the export's `manifest.json` + per-collection `*.ndjson` (files/symbols/calls/inheritances/annotationUsages/usages/dependencies/semanticEdges/routes/flows/dataFlows/unresolvedRefs/resourceDependencies) copied verbatim, plus a deterministic `indexes.json` (`nop-codegraph-indexes-v1`: per-collection rows + sha256 + projection facts such as `callsJavaMainCrossClass` and `mutationsBizMain`). Ingest validates manifest shape, row counts and content hashes (exit 1 on violation). Re-run: `node tools/ingest-code-export.mjs --artifact-dir <exp-split dir> --out analyzed/erp-codegraph`.

#### Nop-Code Resource Dependencies (erp-change-impact M2-WI7)

`analyzed/erp-codegraph/resourceDependencies.ndjson` is the 13th collection of the code graph export: DSL resource dependency edges produced by the nop-code `resource-deps` write trigger (`ResourceDependencyIndexService`) over an existing index, then exported with `--split --collections resourceDependencies` and ingested incrementally by `tools/ingest-resource-deps.mjs --artifact-dir <exp-split> --out analyzed/erp-codegraph`. The trigger uses the pinned CLI `/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-code/nop-code-cli/target/nop-code.jar` against the erp `_tmp/nop-code-db` H2 index; adapter suffixes come from `collectRegisteredSuffixes()` (`orm.xml`, `xmeta`, `xbiz`, `view.xml`, `page.yaml`, `flux.yaml`), so `beans.xml` / `xlib` delta files are outside collection scope. `tools/ingest-resource-deps.mjs` replaces only that collection's bytes and its `rows`/`sha256`/`manifestRows` entries in `manifest.json` / `indexes.json`, preserving the other 12 collection files and entries byte-for-byte; empty exports and row-count mismatches fail loud, and `--verify --out <dir>` checks the complete 13-collection package. Full-package rebuild stays with `tools/ingest-code-export.mjs`.

The seven edge-type vocabulary is `LOADER_REF`, `DELTA_OVERRIDE`, `INCLUDE`, `BIZ_REF`, `FLOW`, `ORM_REF`, `EXPR_REF`; `tools/wi7-resource-deps-report.mjs` reports the distribution and attributes `DELTA_OVERRIDE` edges against committed `_delta` files by VFS-relative coordinate without hardcoding equality (measured on the erp index: 29,673 edges; `BIZ_REF` 15,383 / `LOADER_REF` 10,141 / `INCLUDE` 3,935 / `ORM_REF` 210 / `DELTA_OVERRIDE` 4 / `FLOW` 0 / `EXPR_REF` 0; 2 of 32 committed delta files covered, remaining 30 attributed to unregistered suffixes). This collection is an offline analysis input and is distinct from the `path-list` `nop_resource_edges` graph in §Nop Resource Index: it carries platform-extracted resource dependency edges, is not walked into the query index, and is not wired into `packages/kms-search` graph navigation or impact.

Consumers: `tools/check-arch-patterns.mjs` (`npm run check:arch`) evaluates the erp Processor conventions over this data plane and emits `check-report-v1` (`domain: arch-patterns`; PROC-01 processor-per-mutation, PROC-02 exemption-no-cross-domain-biz, PROC-03 exemption-no-engine-components). Judgment objects are the `@BizMutation` method implementations whose declaring type is a CLASS (469 on the erp checkout); abstract declarations on interfaces (472) are counted separately (`bizMutationOnClass` / `bizMutationOnInterfaceDecl`) and never enter the denominator. Honest boundaries: scope is `src/main/java` Java symbols; a class-implemented mutation with zero main call out-edges is `NOT-APPLICABLE(calls-empty)` — the tool attributes the slice to the measured absence of out-edges and draws no conclusion about why they are absent. PROC-02 / PROC-03 accept `--depth <n>` (default 1, one hop): the verdict `assumptions` carry `judgmentDepth`, and depth > 1 computes hits over the transitive call closure (cycle-safe); a depth-1 PASS states "no objects at the declared depth", never a whole-graph claim. The exemption registry (`erp:docs/architecture/processor-per-mutation-exemption-registry.md`) is a human-facing ledger the tool does not read — hits surface as FAIL and are attributed via the convergence `--attributed` list. `moduleOf` attribution reads the `module-<x>/` path segment only.

The reverse/multi-hop surface is `tools/code-impact.mjs` (read-only): given `--symbol <qualifiedName[#method]>` or `--hook <Class.method>` it reports direct callers, the reverse call closure (aggregated by class and module), reachable `@BizMutation` actions (interface declarations excluded, with an explicit `entry-not-in-java-graph` flag when no action is reachable and the closure is exhausted), virtual-dispatch fan-out over the declaring type (direct/transitive subclasses, overriding census), all as graph algebra over `calls` + `inheritances` + `annotationUsages` without parsing source. Edges carry `approx: exact | upper` (declared-type-based resolution is an upper bound); the default scope is `src/main/java` and `--scope all` reports main and test separately. Output is a `knowledge-report-v1` envelope (`domain: code-impact`); an unresolvable input reports `inputs-absent` instead of being silently omitted.

#### ERP Feature-Registry Data Plane (erp-change-impact)

`analyzed/erp-feature-registry/` is produced by `tools/ingest-feature-registry.mjs` from the read-only erp checkout (`--input`, default `/Volumes/data2/app/nop-app-erp`) as a standalone package — the erp registry SSOT has a different schema family from the `knowledge-export/v1` envelope (no contentHash mechanism), so it is never physically merged into `analyzed/erp-knowledge/`; the two packages join on the `featureId` string. Sources: `erp:docs/requirements/features/*.features.yaml` (`feature-registry/v1`), `erp:docs/testing/test-cases.yaml` (`test-case-registry/v1`), and `feat:featId` attributes over the erp xbiz source trees (`module-*/<mod>/src/main/resources/_vfs/**/*.xbiz` only — `target/`, `_dump/`, `_tmp/` derived copies are excluded, which matches the committed-HEAD census of 21 files / 54 bindings). Measured on the 2026-12-25 export generation: 135 features over 20 files, 986 test cases, 54 bindings.

- **Files**: `manifest.json`, `features.json`, `test-cases.json`, `bindings.json` (each binding carries `file:line` evidence, the enclosing entity from the `model/<Entity>/` path segment, the enclosing `<mutation name>` or `null` for the root `<biz>` binding, and the sorted `featureIds[]`), `indexes.json` (`featureIdToTestCases`, `featureIdToTestcaseCount`, `featureIdToStatus`, `entityToFeatureIds`, `actionFeatures`), `gap-registry.json`. Re-run: `node tools/ingest-feature-registry.mjs --input <erp-root> --output analyzed/erp-feature-registry`; `--verify` re-reads only the written package (manifest sha256 + counts) and never the erp checkout. Output is deterministic (sorted keys, no clock timestamps), so a re-run over unchanged sources is byte-identical.
- **Gaps (watch-only)**: `dangling-featId` (xbiz binds an unregistered feature), `feature-without-testcase`, `tc-dangling-feature`, `testcase-without-feature`. Findings are data, never verdicts; schema violations exit 1 while the package is still written with `manifest.status: 'violations'`. Exit codes: 0 clean, 1 violations, 2 usage/IO.
- **Acceptance recipe**: `node tools/ingest-feature-registry.mjs --recipe action-features --id ErpSalOrder` walks entity → action (`approve` / `reject` / `submitForApproval` …) → `feat:featId` → feature (`SAL-ORDER-002`, `SAL-STATE-006`) → test-case counts, each non-zero. `--get <id>` returns a single feature or test-case record. This package is an offline analysis input in the same role as the registry exports above: it declares no `model-package-v1` manifest and is not walked into the query index; object-graph casting remains roadmap M2-WI13 scope.

#### ERP String-Bindings Data Plane (erp-change-impact WI4)

`analyzed/erp-string-bindings/` is produced by `tools/ingest-string-bindings.mjs` from the read-only erp checkout (`--input`, default `/Volumes/data2/app/nop-app-erp`) as an additive derived edge table under the dual-adjudicator ruling (§String-Binding Edges above): literal text-level extraction only — no XPL evaluation, no Java parsing, no heuristic edge filling, xlib `<source>` never read. Extraction scope is the source-layout trees (`src/main/resources/_vfs`; `target/` / `_dump/` / `_tmp/` derived copies excluded), hand-written views only (paths containing `/_gen/` are excluded). Edge schema per edge: `{type, from, to, via, file, line, provenance: 'string-binding', epistemic: 'measured', unresolved?}` over four types — `action-bean` (`inject('X')` / file-level `inject` targets joined against `analyzed/erp-assembly/beans.json` bean ids), `action-action` (`thisObj.invoke("X")` on the same bizObj), `view-action` (`@mutation:E__M` / `@query:E__M`, resolved through labeled `resolutionTier`s: `xbiz-declared` against `analyzed/erp-assembly/actions.json`, `bizmodel-annotation` against `<Entity>BizModel` `@BizMutation`/`@BizQuery` methods via the codegen naming convention over the nop-code export, `codegen-crud` against the closed platform CRUD set gated on a generated biz base — each tier filterable, never presented as xbiz-declared), and `feature-action` joined from `analyzed/erp-feature-registry/bindings.json` without a re-scan (`via: 'feat-attr'` for action-level bindings, `via: 'feat-attr-file-expanded'` for entity-level bindings deterministically expanded over same-file declared actions).

- **Files**: `manifest.json` (tool, sources, counts, per-file sha256), `edges.json` (the edge table, `schemaVersion: string-bindings/v1`), `resolution.json` (inject-target bean id → class → method closure with inheritances up-walk, `approx: upper` declared-type scope), `report.json` (dual-scope counts: measured working-tree extraction vs the committed-HEAD audit cross-check, inject resolution rate, view resolution tiers, feature-join summary, drift deltas with explanations), `gap-registry.json` (watch-only four kinds: `unresolved-inject`, `dangling-view-ref`, `invoke-target-missing`, `feature-join-unmatched`). Output is deterministic (sorted keys, no clock timestamps); re-run over unchanged inputs is byte-identical.
- **Commands**: `node tools/ingest-string-bindings.mjs --input <erp-root> --output analyzed/erp-string-bindings` (full ingest; exit 0 clean, 1 violations, 2 usage/IO); `--recipe entry-chain --id <Entity>` prints the per-action entry chain (view button → xbiz action `<source>` → inject bean → Processor methods (upper) → `assertCan*` guard via codegraph calls, `complete: true` when the guard is reached) — for `ErpSalOrder#approve` the chain terminates at `assertCanApprove` in `ErpSalOrderApprovalStateMachine.java`; `--check-dangling` asserts zero dangling non-_gen view references (exit 1 with the list otherwise); `--verify` re-reads only the written package (manifest sha256 + counts + per-edge `provenance` check). Like the registry packages, it declares no `model-package-v1` manifest and is not walked into the query index.

## Index Projection

Each subdomain owns one SQLite index, a projection of that library's documents. Core tables:

| Table | Role |
| --- | --- |
| `libraries` | library id, name, provider, layout, profile, access, index state |
| `documents` | library + document id, target path, class, source identity, content version, index time |
| `chunks` | library + document + chapter + kind + ord, title, summary, keywords, pages, breadcrumb, text, text hash |
| `chunks_fts` | FTS5 external-content table over chunks |
| `vectors` | chunk id → text hash/dimension mapping; vector payload cached by hash |
| `embed_cache` | content-hash embedding cache |
| `index_meta` | tokenizer, chunker identity, embedding model/dimension, schema version, build state |

Indexing walks each library through its provider and layout, applies the library's indexing options, and writes chunks in transactions. Incremental semantics stay hash-based: unchanged chunks cost zero; changed chunks are rewritten with embedding pending; vanished chunks are deleted. Full rebuilds build a temporary database and rename it into place. Each chunk's embedding input is title + breadcrumb + summary + up to 6000 characters of body text (the default chunk-size budget); a body longer than that is still embedded only up to the 6000-character cap. The embed-input key is content-addressed, so changing this recipe (or the vector payload) requires re-embedding; vector-pack manifests carry `embed-text-recipe-version` and a newer recipe rejects old packs.

**Upstream producer.** The PDF pipeline service (`packages/kms-ingest/`, owner doc `docs/architecture/pdf-pipeline-service.md`) can publish a finished workdir into the analyzed corpus and then hand off to this indexer for that single target: `node packages/kms-search/index.ts --target <target> --corpus <analyzedRoot> --root <repo>`. The service only hands off; the index stays owned here, and the handoff always names its corpus so a publication never walks or writes the production corpus by accident.

The schema keeps a `library_id` discriminator and a `source_uri` on documents and chunks for forward compatibility. The first deployment binds one library per index file; cross-library federation is deferred.

### Office Chunk Metadata And Disposable-Index Proof

A non-PDF document's chapter text chunks append two keyword tokens in fixed order: `source-format=<format>` (from `state.yaml` `source-format`) and `assets=<N>` (the `assets[]` length of `<workdir>/assets/manifest.yaml`; `0` when the manifest is absent or malformed). PDF chunks get no new tokens, so their projection is unchanged. `chunkDoc` takes both values as options (`sourceFormat` defaults to `pdf`, `assetCount` to `0`), and `index.ts` reads them from the walked document. The tokens go on chapter text chunks only: image-text, claim and wiki chunks keep their own keyword sets. `chunks.keywords` is persisted but neither FTS-indexed (`chunks_fts` covers text/title/summary) nor projected into search hits, so consumers read it from the chunk row.

The index is disposable: `packages/kms-search/tests/office-workdir.test.ts` indexes a synthetic S5-done Office workdir, runs the fixed query set (three positive queries asserted on `text_snippet` plus their evidence file paths, and a negative query that returns nothing), then deletes `index-data` and runs the single-target handoff (`index.ts --target <target> --corpus <root> --root <root> --config <config> --json`, reporting `docsIndexed: 1` and `freshnessScope: target`), deletes it again and re-indexes. The `{doc, chapterFile, kind, ord, pages, keywords, text}` projection is identical field by field to the pre-handoff baseline, so a rebuild comes only from the analyzed workdir and never from the previous index.

### Store Seam And Direct-SQL Gate

`StorePort` (`packages/kms-search/src/store.ts`, re-exported from `packages/kms-search/src/types.ts`) is the language-neutral contract over one subdomain's index. It mirrors the full consumed surface of the concrete `Store`: document/meta CRUD, upsert and prefix drop, embedding pin/cache and coverage bookkeeping, vector attach/link/load, counts, and `transaction` / `exec` / `close`, plus the deprecated `db` escape hatch. `Store implements StorePort` with no behavior change. `ServiceState.store` and `ServiceState.storeFor()` stay typed to `Store` (callers use the concrete surface), and a typecheck-only assertion in `packages/kms-search/tests/store.test.ts` keeps the mirror honest. `db` is deliberately not `readonly`: that protects only the reference, not writes through the handle.

A second storage backend is configured when any registry library declares `storage.provider` other than `filesystem`. `node scripts/check-store-seam.mjs` (opt-in `check:store-seam`, deliberately outside `check`) inventories every `.db.prepare` / `.db.exec` call site outside `packages/kms-search/src/store.ts`, grouped by file, against `packages/kms-search/scripts/baselines/store-seam-baseline.json`. While only the filesystem backend is configured it reports the inventory without failing. Once a second backend is configured it fails if call sites exceed the registered baseline, giving the migration a measurable target; `check:store-seam:update -- --reason "<decision>"` re-registers only through an explicit decision.

## Knowledge Objects (WI1)

Beyond PDF-derived chunks, the service carries typed **knowledge objects** for the platform lifecycle (contract: `docs/design/nop-platform-knowledge-governance-design.md` §2.1/§2.3/§2.4). One envelope covers all object types — `requirement`, `design`, `plan`, `workitem`, `test-result`, `analysis-finding`, `decision`, `governance-state`, `model-check-result`, `derived-knowledge`, plus the six erp-knowledge package families `erp-doc`, `erp-feature`, `erp-test-case`, `erp-issue`, `erp-run`, `erp-annotation` (M2-WI13, additive in `KNOWLEDGE_OBJECT_TYPES`) — with a lifecycle `status` (`draft` / `accepted` / `superseded` / `deprecated`) accepted at write time; status-transition governance is a later work item. Every object carries required provenance (`sourcePath`, `contentHash`, `capturedAt`, `producer`).

- **Identity and bodies**: object ids are content-addressed (`ko_` + 32-hex sha256 over the canonical identity: type, title, sourcePath, producer, contentHash, body hash); duplicate puts of identical content are no-ops with the identical id. Bodies live in the content-addressed blob store (`packages/kms-search/src/blobs.ts`) under the shared gitignored `blobs/<2-hex>/<sha256>` tree with the library registry's raw PDFs; writes are idempotent (same content = same path, no rewrite).
- **Persistence**: `packages/kms-search/src/knowledge-objects.ts` stores objects in their own SQLite tables (`knowledge_objects`, `knowledge_object_links`, `knowledge_object_anchors`, `knowledge_object_meta`, `knowledge_object_unresolved_refs`, DDL in `packages/kms-search/src/tables.ts`) with indexes for type/status/link-target lookups. `knowledge_object_unresolved_refs` (T5, requirements-traceability design §6.1) holds the failed exact-reference tokens of `derived-knowledge` objects under the unique key `(object_id, field, token)` — attached object metadata outside `canonicalIdentity`, written through the seam's `replaceUnresolvedRefs` (replace-write per object) and read sorted by `(field, token, reason)` through `getUnresolvedRefs`. These tables are independent of the disposable chunk index: a corpus rebuild rebuilds chunks, never objects.
- **Typed links and anchors**: links are typed `derived-from | implements | verifies | supersedes | affects | cites | depends-on` plus the closed eight-type erp-knowledge-package vocabulary `covers | covered-by | tracks | tracked-by | evidenced-by | evidence-for | annotates | documented-in` (M2-WI13, additive in `TYPED_LINK_TYPES`) and point at ko ids or external anchor refs. Anchors are weak references to an external authority graph (`kind: code-symbol | resource-path | biz-method | orm-field`, `ref: nop-code:<symbolId> | vfs:<path>`, optional three-state `graphFingerprint`, `confidence: exact | heuristic`); WI1 stores anchors — resolution and navigation are later work items. The envelope is honest: a link whose ko target does not exist (or links the object to itself) is recorded in the object's `unresolvedLinks` and persisted with `resolved=0`; it is never silently dropped and missing links are query results, not write failures. Malformed input (unknown type/status/link type, unknown anchor kind or URI scheme, missing provenance) is a rejected write. `depends-on` (T4, requirements-traceability design §5.5) is directional requirement → requirement and only accepts a `ko_` target: a source object of any other type or a non-`ko_` target (anchor refs, `requirement:` tokens, other schemes) is a rejected write; a missing `ko_` target, a self-link, or an existing non-requirement target is stored unresolved with `reason: target-not-found | self-link | wrong-target-type`.
- **Retrieval plumbing**: object text flows into the existing FTS index build through the dedicated adapter `objectChunk()`/`indexObject()` (one synthetic text doc per object under the target `ko/<type>/<id>`), so `type` acts as a filter dimension through the existing whitelisted `org`/`system` filter fields (`org=ko`, `system=<type>`). The PDF chunk rebuild path is unchanged; object rows enter only when a caller indexes them explicitly. List/query helpers select objects by type, status, or link target for later traceability consumers.

### ERP Knowledge-Package Object Cast (M2-WI13)

`tools/cast-erp-knowledge-objects.mjs` casts `analyzed/erp-knowledge/knowledge.json` (read-only) into `knowledge-objects.sqlite` through `KnowledgeObjectStore`, leaving the existing object rows untouched. Each of the six package families maps to its `erp-*` `ObjectType` (`DOC→erp-doc`, `FEAT→erp-feature`, `TC→erp-test-case`, `ISSUE→erp-issue`, `RUN→erp-run`, `ANN→erp-annotation`), with `status: accepted`, `provenance.registry#<id>` as `sourcePath`, the package `contentHash`, a fixed `sourceCommit`-derived `capturedAt` (excluded from `canonicalIdentity`), and deterministic canonical-JSON body over the object envelope minus `typedLinks`. Ids are content-addressed through `deriveObjectId`, so a re-run over unchanged input dedups to identical ids with zero object or link growth.

Because `put()` short-circuits on an existing content-addressed id, every link is attached after the object pass through the idempotent `addLink()` path; in-package targets resolve to the target's cast `ko_` id, and an absent package target maps deterministically to the `ko_` id its projected object would have had so `addLink()` records it honestly as `resolved=0` with `unresolvedLinks` (`target-not-found`), while a self-link records `self-link`. The tool asserts that every expected `(from, type, target)` link is present on its stored object, so no link is silently dropped. `--verify-navigation <featureId>` (default `FIN-VOUCHER-001`, runnable against the stored graph without re-reading `analyzed/`) proves the `erp-feature` object reaches `covers` `erp-test-case` objects and `documented-in` `erp-doc` objects along real resolved links, and reports link resolved/unresolved counts and store totals. Cross-graph resolution of the package's anchors (`entity`/`featureId`/`registry`) remains outside this cast contract.

## Nop Resource Index (WI4)

The graph also carries KMS-owned **nop-resource** nodes for nop-entropy platform structure (contract: `docs/design/nop-platform-knowledge-governance-design.md` §2.5). Unlike knowledge-object anchors (weak references into an external authority graph), these are navigable nodes KMS holds itself.

- **Node kinds**: `nop-module` (one node per module directory, id `nop-module:<moduleId>`) and `nop-resource` (one node per VFS resource path, id `nop-resource:<vfsPath>`). Resource rows carry `dslKind` (`view` / `xbiz` / `xmeta` / `orm` / `flux`, else `other` — a path whose kind is not inferable is kept queryable, never dropped), `moduleId`, and `deltaLayer` attribution.
- **Edge kinds**: `EDGE_KINDS` in `packages/kms-search/src/graph.ts` includes `nop-module-dep` (from `app.module.yaml` `dependsOn` — the plain YAML manifest is the module-structure source, not XDSL), `nop-delta-override` (from a delta resource under a `_delta/<layer>/` segment to its inferred base path), and `nop-resource-of` (module containment — added so module nodes are navigable to their resources rather than reachable only through module-dep edges). These edges carry no `library` tag: the nop graph is corpus-level platform structure and stays visible under every library filter in `filterEdgesForLibrary`.
- **Configuration and roots**: `nop-resources.vfs-root` accepts a string or an array of strings; entries may be globs. `packages/kms-search/config.erp.yaml` binds the erp corpus as one glob (`"${ERP_DIR:-/Volumes/data2/app/nop-app-erp}/**/_vfs"`) and documents an optional second nop-entropy platform root; it is deep-merged over `config.default.yaml` and passed with `--config`. Glob entries expand through `node:fs` `globSync` to directories only, excluding any path with a `target` / `node_modules` / `_dump` / `.git` segment. Root order is priority order: all roots merge into one VFS namespace and the first configured root wins for a duplicate VFS path. Delta pairing and module containment run in a second pass after every root is collected, so a delta under one root pairs with its base under another.
- **No XDSL parsing**: resource metadata comes from paths and `app.module.yaml` manifests only. The collector (`packages/kms-search/src/nop-resources.ts`) lists directories and reads nothing else; DSL resource file contents (`.view.xml` / `.xbiz` / `.xmeta` / `.orm.xml` / `.flux.json`) are never opened — a sentinel test in `packages/kms-search/tests/nop-resources.test.ts` proves fixture DSL content cannot leak into any stored row.
- **Granularity**: every resource row and edge is labeled `granularity='path-list'` — kind/module/delta attribution is inferred from naming conventions only. When the nop-code resource-dependency export lands (nop-entropy roadmap WI1/WI3), the collector's typed `nop-code-export` source branch — currently an explicit not-implemented throw — is reopened additively and finer attribution arrives without a schema change.
- **Persistence and rebuild**: tables `nop_resources`, `nop_resource_edges`, `nop_resource_meta` (DDL `NOP_RESOURCE_SCHEMA` in `packages/kms-search/src/tables.ts`) live in the disposable index db, physically separate from the `knowledge_object_*` tables. They are derived index data: the corpus index build replaces them wholesale in one transaction (`Store.replaceNopResources`) when the normalized root list is non-empty; an unset, empty, or whitespace-only `vfs-root` keeps them empty and the graph degrades silently. An empty collection never reaches the sink: an empty normalized root list (`requires vfsRoot`), a glob matching no directories (`no VFS roots matched`), or a collection with zero resources (`no VFS resources collected`) fails the build before `replaceNopResources`, so a misconfigured path cannot silently clear an existing graph.
- **Navigation**: `loadNopResourceGraph` reads these tables read-only (mtime-keyed cache) and `loadConfigGraph` serves the result through the existing `mergeGraphs` path, so `graphNeighbors` / `graphPath` / `resolveNodeId` navigate platform structure with no special-casing and no new endpoints. The nop graph is platform structure independent of the curated concept map: with `domain.conceptMap.enabled` not true, `loadConfigGraph` returns the nop graph alone (still `null` when no nop data exists, preserving the 503 degradation); when enabled, both graphs merge exactly as before. `/v1/graph` and the guidance graph consumers (`graphRelatedForQuery` / `graphDigForQuery` / `graphSeedDocs`) share that one loader, so they see the same source.
- **erp corpus measurement**: over the erp checkout's 114 `_vfs` roots (generated trees excluded), 4626 unique VFS paths (4703 physical files) collect into 5943 rows (4626 resource rows plus module nodes) and 4636 edges — 4625 `nop-resource-of` and 11 `nop-delta-override`. 16 unique delta paths exist; 11 pair with a base inside the checkout and 5 do not (4 bases are nop-entropy platform resources, and `_delta/default/erp/xlib/erp-page-lib.xlib` has no local base). The checkout contains no `app.module.yaml`, so `nop-module-dep` is 0 on the real corpus; that data gap is owned by the module dependency DAG work item (erp-customization-qa WI9, Maven dependencies) and the collector keeps the edge kind registered for it.

## String-Binding Edges (Ruling, erp-change-impact WI4)

KMS extracts string literals from DSL artifacts it already ingests (xbiz, hand-written views) into an additive derived edge table: xbiz `<mutation>` `<source>` presence with its `inject('X')` / `thisObj.invoke("X")` literals, `feat:featId` attributes, and view `@mutation:E__M` / `@query:E__M` references, producing `action→bean`, `action→action`, `view-control→action`, and `feature→action` edges. The dual-adjudicator ruling (`docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md`) scopes this as literal text-level extraction inside the offline ingest tooling — no XPL expression evaluation, no Java parsing, no parsing inside `packages/kms-search` (the no-XDSL-parsing sentinel above is unaffected). Unresolvable targets are recorded `unresolved`, never guessed or heuristic-filled (any future heuristic edges must carry an `epistemic`/`matchKind` label and stay filterable from measured edges). Edges are labeled string-binding derived, distinct from nop-code `calls`/`inheritances`; the ruling does not extend to xlib `<source>` (unchanged never-read rule) and does not rebuild nop-code graph capability.

## Derived Artifact Graph (Ruling, erp-change-impact WI5)

`erp-artifact-graph-v1` is an approved third derived edge store: a deterministic, rebuild-only projection joined from existing registered data faces (string-binding edges, xmeta/xbiz/orm/view indexes, the feature registry, the nop-code graph export). It is not an authority: every edge carries `provenance` (`structural` / `name-match` / `platform-rule`) and `epistemic` aligned with the knowledge-surface epistemics channels (`structural` ≤ measured; `name-match` edges are always heuristic and query-filterable, never presented as proved in v1 checks). It lives in its own DDL tables with one-transaction wholesale replace (same pattern as `nop_resources`/`nop_resource_edges`), never inside those tables and with no cross-references into them; builders write no other store and parse no source code. The §Unified Graph Query Surface clause above is unaffected: its scope is the join discipline between the two fingerprinted authorities (knowledge vs code), and a derived projection that keeps single-source-of-truth in the source faces is compatible with it.

Implementation (WI5): the closed vocabularies are 16 node types (`orm-entity`, `orm-field`, `xmeta-prop`, `xbiz-action`, `bean`, `java-class`, `java-method`, `state-transition`, `dict`, `config-key`, `view-col`, `page`, `i18n-key`, `auth-label`, `test`, `feature`) and 11 edge kinds (`derives-from`, `binds-by-name`, `injects`, `calls`, `overrides`, `delta-overrides`, `displays`, `validates-by-dict`, `grants`, `tested-by`, `covers`), owned by `ARTIFACT_NODE_TYPES`/`ARTIFACT_EDGE_KINDS` in `tools/build-artifact-graph.mjs`. The storage DDL is `ARTIFACT_GRAPH_SCHEMA` in `packages/kms-search/src/tables.ts` (`artifact_nodes` / `artifact_edges` / `artifact_graph_meta`, ensured idempotently by `ensureArtifactGraphTables`); the write path is the single-transaction wholesale replace `Store.replaceArtifactGraph` in `packages/kms-search/src/store.ts` (same busy_timeout/schema-init semantics as `replaceNopResources` via `openStore` — the builder never opens a bare `DatabaseSync`); the read path is the mtime-keyed read-only loader `loadArtifactGraph` in `packages/kms-search/src/graph.ts`, whose edge ids ride the additive `EDGE_KINDS` entries and which maps `provenance`→`evidence`, `epistemic`→`confidence`, and tags heuristic edges with `library: 'name-match'` so `filterEdgesForLibrary` scopes them out of any real library view while unfiltered navigation still sees them. The db file is `packages/kms-search/index-data/artifact-graph.sqlite` — a sibling of, never a table set inside, the disposable index db `kb.sqlite`, because the corpus rebuild swaps `kb.sqlite` wholesale (`rebuildAtomically`) and would wipe artifact tables living there. Rebuild command: `node tools/build-artifact-graph.mjs --analyzed analyzed --db packages/kms-search/index-data/artifact-graph.sqlite --verify` (join-only over the eight `analyzed/` faces; per-edge content-addressed ids `ag-<sha256-16>` over `from+kind+to+via`; the string-binding `resolutionTier` map is exhaustive and fail-fast — `xbiz-declared`=structural/measured, `bizmodel-annotation`=name-match/heuristic, `codegen-crud`=platform-rule/heuristic, tier-less literal edges=structural/measured, any unmapped tier refuses the build; empty extraction fails before replace; unresolved joins are stored per-edge with `unresolved=1` and counted in the build report; `nop_resources`/`nop_resource_edges` are never written). Acceptance walk (audit E-5): `node tools/artifact-graph-walk.mjs --db packages/kms-search/index-data/artifact-graph.sqlite`. Current projection counts: 103,040 nodes / 183,117 edges / 249 unresolved edges; `delta-overrides` is honestly 0 (delta view cols in the model face share no (entity, grid, col) base key — inputs-absent per the WI5 adjudicated deferral) and every other edge kind is populated.

### Change Pattern Library (erp-change-impact WI6)

`tools/data/change-patterns/` holds the `change-pattern-v1` library: one deterministic, key-sorted JSON file per change pattern (`add-persisted-field`, `add-state-transition-policy`, `add-action-processor`, `override-delta-bean`, `add-config-key-switch`), checked into this repository rather than generated into `analyzed/`. Every pattern declares `id`, `schemaVersion`, `primary`, `P` (authoritative change points), `D` (derived-family rules with `pathTemplate`, `regenerate`, `family`, `source`), `F` (mechanism list with `via`, `direction`, `condition`, `mechanism`), `V` (verification obligations), `source` (platform anchors and erp docs), `calibration.commits` (≥3 committed erp commits each), and `epistemic`. All patterns and all `P`/`D`/`F`/`V` entries are `heuristic`: escalation to `measured` requires E-8 git-history recall calibration, so a pattern never claims measured status before that calibration.

`tools/change-plan.mjs` is the read-only executor: `--pattern <id> --entity <Entity> [--action <name>] [--key <key>] [--calibration <commit>] [--format json|text]`. It writes nothing to `analyzed/` or to the erp checkout; it consumes existing registered data faces (`analyzed/erp-orm/`, `analyzed/erp-model/`, `analyzed/erp-assembly/`, `analyzed/erp-config/`, `analyzed/erp-feature-registry/`, `analyzed/erp-string-bindings/`, `analyzed/erp-codegraph/` via `tools/code-impact.mjs`, and `packages/kms-search/index-data/artifact-graph.sqlite`) plus read-only `existsSync` and `git show --name-only --format=` / `git cat-file -e` against `ERP_DIR` (default `/Volumes/data2/app/nop-app-erp`). No ERP Java/XPL source parser or LLM is involved. Each projected `P`/`D`/`F`/`V` item carries `provenance`, `epistemic`, `status`, and an evidence path; the underlying edge's own `epistemic` is preserved separately as `edgeEpistemic` so a measured edge never promotes the heuristic pattern to a measured claim. Any `F.via` mechanism without a wired evaluator (and any entity whose inputs are absent from the data faces) is reported `status: unresolved` with a reason, never silently dropped.

`D` derivation is rule-driven: `pathTemplate` placeholders (`{module}`, `{modulePrefix}`, `{vfsDir}`, `{domain}`, `{entity}`, `{lang}`, `{dialect}`) come from `analyzed/` and the WI5 artifact graph, and every candidate path is admitted only after a real existence check against the ERP root or the calibration commit's committed file list (`_dump/`, `target/`, `_tmp/` excluded). With `--calibration <commit>`, the tool scores `D` recall separately from independent hand edits: `predictedD` (`regenerate: always`) is scored against the commit's file list, hand-synced `deploy/sql` DDL (`regenerate: never`) is reported separately, and remaining commit files land in `falsePositives[]` with declarative `attribution` rules from the pattern (never hardcoded commit filenames). The envelope includes a `knowledge-report-v1` report whose `facts` carry the measured recall counts and whose `signals` carry one heuristic attribution entry per false positive.

The E-8 git-history recall benchmark is `tools/change-recall-benchmark.mjs` over the fixed 15-triple matrix `tools/data/change-recall-calibration.json`, with machine-checkable questions in `docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json` and answer record in `docs/analysis/2026-12-27-1145-change-set-recall-benchmark-answers.md`; its scoring contract, separate `dRecall`/`handEditRecall` denominators, and re-baselining rule live in `docs/architecture/analysis-benchmark.md` §Change-Set Recall Benchmark. Prediction never receives a commit filename or `--calibration`; patterns remain `heuristic` until an independent ruling on the calibration evidence.

### Derived Family, Shadow Entities And Layout Override (erp-change-impact WI10)

`tools/model-surface-report.mjs` is the read-only E-10 model-surface reporter. It consumes `analyzed/erp-orm/` (authoritative declarations), `tools/data/change-patterns/add-persisted-field.json` (codegen D family), `packages/kms-search/index-data/artifact-graph.sqlite` (xmeta-prop `source_ref` → `vfsDir`), and the committed ERP HEAD through `git show` / `git grep` / `git ls-files` / `git rev-parse` only; it never writes `analyzed/`, never parses Java/XPL, and never invokes an LLM. Four fixed modes (`--family`, `--shadows`, `--layouts`, `--acceptance`) regenerate three deterministic, key-sorted, timestamp-free JSON reports at fixed paths — `tools/data/derived-family-report.json`, `tools/data/shadow-entities-report.json`, `tools/data/layout-override-report.json` — with a stdout summary; `--acceptance` regenerates all three and prints the combined acceptance envelope. Usage/IO errors exit 2; any `notGenCode="true"` shadow that cannot be classified into the 23 multi-declaration `tableName` targets is **fail-loud exit 1** (no `unresolved` pass path).

- **Derived family check**: for each of the 368 distinct authoritative FQCNs in `analyzed/erp-orm/`, the 8 codegen rules of `add-persisted-field.json` expand into exactly 9 file slots (the two `derived-i18n` languages are separate slots). Context derivation follows `tools/change-plan.mjs`: authoritative declaration = most fields among same-name ORM declarations, `module` from that declaration's `source.file`, `modulePrefix` from the committed `_gen/_<Entity>.java` path, `vfsDir` from the artifact-graph `xmeta-prop` source_ref, `domain` from the FQCN. Every slot is admitted only by committed-HEAD `git ls-files` existence, carrying `provenance: 'platform-rule'` and `epistemic: 'measured'`; `hand-synced-sql` is excluded from the 9. Missing slots are listed verbatim, never fabricated. On the pinned ERP HEAD `c889aab2f`: 353/368 entities have all 9 slots, 15 contract domain entities miss the two DTO slots (`InputBean`/`OutputBean`) because their committed path uses `app/erp/ct/...` while the pattern template derives `app/erp/contract/...`, i.e. 3282 present / 30 missing of 3312 checked slots.
- **Shadow entities**: `analyzed/erp-orm/` has 481 declarations / 368 distinct FQCNs / 23 multi-declaration groups; ERP committed HEAD has 113 `notGenCode="true"` lines under `*/model/*.orm.xml`, each carrying a `tableName` that resolves to exactly one of those 23 targets. The reporter joins by `(file, tableName)` against the 23 groups, picks the target's authoritative declaration by the same "most fields" rule used in `tools/change-plan.mjs` deriveContext, emits 113 `shadow-of` edges to 23 targets with `unresolved=0`, and records `主实体字段 − 影子列` (`missingFromShadow`), source file:line, `provenance: 'structural'`, `epistemic: 'measured'`, and `noPropagation: true` so adding a field to a master entity is not propagated to shadow copies.
- **Layout override**: hand-written views containing `<layout x:override="replace">` replace the generated `<form>` layout wholesale. For each of the 241 matching files on HEAD `c889aab2f`, the reporter pairs the committed `_gen/_<Entity>.view.xml`, extracts `<layout>` field tokens (`name[label]`, skipping `=` banner lines), and emits `missingProps` = generated fields absent from the replaced layout, with `nonAuditMissing` (fields outside `delVersion` and the `AUDIT_SYSTEM_FIELDS` allowlist `id`, `nopFlowId`, `createTime`, `createdBy`, `updateTime`, `updatedBy`, `approved*`, `posted*`) and one-command regeneration from `--layouts`. All 241 have at least one missing prop (241 miss `delVersion`; 39 also miss non-audit fields). The 241 vs 242 any-`x:override="replace"` delta is attributed per file in `summary.deltaAttribution`: `ErpMdMaterialCategory.view.xml:71,87` places `replace` on two `<table>` elements instead of `<layout>`, and the reporter fails loud if that attribution changes.
- **Truth pointers**: these three reports are the measured truth surface for the `D` codegen family, `F.via=shadow-copy` (`not-propagated`) and `F.via=layout-replace` (`conditional`) mechanisms. They are additive evidence only: `tools/data/change-patterns/*.json`, `tools/change-plan.mjs`, `tools/change-recall-benchmark.mjs`, the WI8 matrix/benchmark, `analyzed/`, and `nop_resource_edges` are unchanged.

## Lifecycle Producer Adapters (WI2)

Producer adapters ingest lifecycle artifacts into the knowledge-object store through the WI1 write path (contract: `docs/design/nop-platform-knowledge-governance-design.md` §2.2; adapter module `packages/kms-search/src/producers.ts`, CLI `packages/kms-search/src/ingest-lifecycle.ts`).

- **Command**: `node packages/kms-search/src/ingest-lifecycle.ts --source requirement|plans|test-results|decisions|all [--path <root>] [--db <path>]`. One invocation is one capture batch. It prints a JSON batch envelope `{ capturedAt, source, minted, deduped, skipped[], objects[] }` — `deduped` counts objects whose `put()` returned `created=false`, `skipped` lists unreadable sources with reasons (an absent source root is skipped and reported, never faked). Exit codes: 0 clean, 1 usage/config error, 2 every requested source skipped.
- **Source families**: nop-entropy requirement docs (`type=requirement`, default root `~/app/nop-entropy/docs/requirements`, verbatim file body); this repo's `docs/plans/**/*-plan.md` frontmatter plans (`type=plan`) plus roadmap WI checkbox lines parsed into `type=workitem` objects and one `type=governance-state` snapshot per roadmap; the `test-results/` tree (`type=test-result`, T2 `test-result-v1` normalized — see below); ADR/decision records (`type=decision`, default root `docs/decisions/`). All objects land as `status: draft` with full provenance (`sourcePath` repo-relative when inside the repo, `sha256Hex` of the artifact bytes, shared batch `capturedAt`, `producer: wi2-adapter/<family>`); the T2 test-result family is the one exception, landing `status: accepted` per its contract.
- **T2 test-result-v1 normalization** (contract: `docs/design/requirements-traceability-design.md` §5.2): `captureTestResults` stores every file under the `test-results/` tree as a normalized `test-result` object — the raw file bytes go into the blob store and their blobRef is the body's `rawEvidence`; the body is the deterministic closed four-field line format `test-result-format: "test-result-v1"` / `outcome ∈ passed|failed|skipped|unknown` / `acs[]` (deduped, UTF-8 sorted, unknown `[]`) / `rawEvidence: <sha256>`. `title = "test-result :: " + sourcePath + " :: " + outcome`, `status: accepted`, `provenance.contentHash = sha256(canonicalJson({sourcePath, outcome, acs, rawEvidence}))`. `outcome` is decided ONLY from machine-readable report shapes (node:test JSON reporter `stats`, TAP `ok`/`not ok` streams); every other file — free-text logs, unparseable JSON — is explicitly `outcome: 'unknown'`, never guessed from prose. `sourcePath` is the stable repo-relative logical path, `capturedAt` is excluded from identity, the same digest re-ingests as a dedupe no-op, and an outcome/acs/raw-evidence change mints a new `ko_` version.
- **T6 acceptance sidecar `requirement-acceptance-v1`** (schema owner: this section; contract: `docs/design/requirements-traceability-design.md` §2.3): the requirement adapter reads the sibling sidecar `<doc-filename-without-ext>.acceptance.json` (only the last extension stripped, same rule as the T1 logical-key sidecar; the sidecar is the single denominator source — never frontmatter, never body inference). The sidecar is an object with EXACTLY the top-level key `acceptanceRefs`, a non-empty array of `{ ref: string, verification: "automated" | "manual" }` entries with unique non-empty refs, persisted deduped and UTF-8 sorted. Illegal sidecars skip that requirement document in the batch envelope's `skipped` channel (the rest of the batch continues): structural failures — unreadable, illegal JSON, top-level or per-item key-set mismatch — report `reason: "invalid-acceptance-sidecar"`; content failures — empty array, empty ref, duplicate refs, `verification` outside the closed union — report `reason: "invalid-acceptance-refs"`. `acceptanceRefs` persists as the object-metadata JSON column `knowledge_objects.acceptance_refs` (NOT part of `canonicalIdentity`, so it never mints a `ko_` version) under attach-once immutability: a fresh object stores the declared set; an identical re-ingest is a no-op; a stored-null object attaches a newly declared set; a different set against a stored non-empty one rejects the document with `reason: "acceptance-refs-immutable"` — changing the declaration requires new content or a new source path. No sidecar means no denominator is stored and none is inferred.
- **Batch semantics**: one CLI invocation = one capture batch — all objects share one `capturedAt`, and re-capture idempotence over unchanged inputs comes from content-hash dedup alone (object identity excludes `capturedAt`, and derived workitem/governance-state bodies carry checkbox state only, never timestamps). There is no scheduler, daemon, or merge window; `tools/plan-status.mjs` is not a WI2 dependency. Status lifecycle transitions and drift detection are later work items (WI3) and intentionally absent.

## Object Lifecycle Governance and Drift Detection (WI3)

Governance turns the write-time `status` field into a governed lifecycle over the knowledge-object store (contract: `docs/design/nop-platform-knowledge-governance-design.md` §2.3/§4; module `packages/kms-search/src/governance.ts`, CLI `packages/kms-search/src/governance-cli.ts`).

- **Status transitions**: `transitionObject(koId, from, to, reason)` validates against an explicit allowed-transition table (`draft→accepted | superseded | deprecated`, `accepted→superseded | deprecated`, `superseded→deprecated`; `deprecated` is terminal, and `superseded` is terminal apart from that drift). A non-empty `reason` is required on every call, the caller-declared `from` must match the stored status, and a `→ superseded` transition additionally requires a successor object. Each legal transition updates only the stored status column (the row is retained — superseded objects are never rewritten or deleted) and appends exactly one `decision`-type record with `producer=wi3-governance` and `sourcePath=ko:<id>`: the transition log is a set of content-addressed objects, not a parallel ledger, and records are never rewritten or deleted. `transitionHistory(koId)` reads those records and sorts on the `capturedAt` each body carries (the store's `list()` orders by content-hash id, not capture time).
- **Supersede back-links**: on `→ superseded`, the successor object receives a `supersedes` typed link pointing at the old object through the dedicated links-table write path in `packages/kms-search/src/knowledge-objects.ts` (`addLink`; the existing `put()` short-circuits on an existing content-addressed id and cannot attach a link post-write). Resolution follows the honest-envelope rules: an identical re-added link is a no-op, a self-link or missing target is stored with `resolved=0`, never dropped.
- **Drift detection**: `checkDrift({ currentFingerprint })` reuses the check-doc-* script pattern (per-item findings, honest exit codes) as a library module. Anchor checks compare stored `graphFingerprint`s against the supplied current fingerprint — mismatch → `stale-anchor` (observed-vs-expected in the body); an anchor with no fingerprint → `absent-fingerprint`, the expected degraded mode of design §2.3 until the nop-entropy deep-analysis WI10 fingerprint source lands (reported visibility, not a violation). Link checks walk typed links: any `resolved=0` link (self-link or target missing at write time) or a link whose ko target no longer exists is a `broken-link` finding.
- **Findings as objects and CLI**: every finding is minted as a `type=analysis-finding` object (`producer=wi3-drift`, `sourcePath=ko-scan:<snapshotMarker>`) through the WI1 write path; finding bodies carry kind, affected ko ids and observed-vs-expected values but no timestamps, so a re-run over an unchanged store dedups to identical finding ids (content-addressed idempotence, like the re-runnable check-doc-* scripts). `node packages/kms-search/src/governance-cli.ts transition --id <ko> --to <status> --reason <text> [--from <status>] [--successor <ko>]` prints the transition result as JSON (exit 0; a rejected transition is a usage error, nothing written) and `check-drift [--fingerprint <hex>]` prints a findings summary with exit 0 when clean or when only degraded-mode `absent-fingerprint` findings exist; exit 1 is reserved for actionable `stale-anchor`/`broken-link` findings, so CI consumers must filter finding kinds explicitly.

## Governance Automation Feed (WI11)

Roadmap/workitem health from `tools/plan-status.mjs` becomes queryable `governance-state` knowledge (contract: `docs/design/nop-platform-knowledge-governance-design.md` §2.2 WI11 row + §7 risk 2; module `packages/kms-search/src/governance-feed.ts`, a deliberate sibling that leaves WI3's `governance.ts`/`governance-cli.ts` untouched).

- **Machine-readable source**: `node tools/plan-status.mjs --roadmap <roadmap.md> --json` (also `--check`/`--list`/`--unfinished --json`) serializes the same facts the text modes already compute — per roadmap: `{ mode, roadmap, done, total, percent, allComplete, remaining[] }` — with exit codes unchanged and legacy text output byte-identical (proven by the golden-output test `tools/tests/plan-status.test.mjs`, whose fixtures were captured before `--json` landed). The feed performs no analysis of its own: it consumes that payload verbatim.
- **Command**: `node packages/kms-search/src/governance-feed.ts capture --roadmap <path> [--db] [--blob-root] [--repo-root] [--window-ms <n>] [--force]`. One invocation is one capture batch: the feed spawns plan-status and stores the payload as `type=governance-state` (`status: draft`) through the WI1 write path, with provenance `producer: plan-status-feed`, the repo-relative roadmap path as `sourcePath`, and the sha256 of the raw stdout bytes as `contentHash`. The object body carries checkbox state only — no timestamps — so an unchanged payload re-derives the identical content-addressed id, and `deduped` is reported from `put()` returning `created=false`, never inferred.
- **Merge window and honest error path**: captures within a 5-minute window (`MERGE_WINDOW_MS`, the design §7 risk 2 example value) after the last successful capture of the same roadmap are collapsed — no spawn, no write, envelope reports `skipped: 'merge-window'` (`--force` bypasses; window state lives in the disposable `packages/kms-search/index-data/governance-feed-state.json`). A nonzero plan-status exit or unparseable payload takes the honest error path: a `governance-state` object titled `(capture-error)` records the kind, exit code/parse failure and stderr tail and dedups on identical failures — never an empty-success envelope. The feed writes nothing to the roadmap itself: work-item status stays only in roadmap checkboxes (hard rule 6). Exit codes: 0 clean or window-skipped, 1 usage, 2 capture error (envelope still printed).
- **Queryability and scheduling**: captured objects enter retrieval like any other type through the existing `objectChunk()`/index plumbing (`org=ko`, `system=governance-state` filter). The feed is invocable only — no daemon, cron, or timer; scheduling is an adjudicated out-of-scope successor of the WI11 plan (design §2.2 pull model stays a roadmap-owner decision).

## Code Anchors and the Cross-Code-Graph Node (WI6)

Knowledge-object anchors become navigable: the `nop-code:` evidence scheme, the `code-anchor.ts` resolution module, and a deepsearch node that crosses the document → anchor bridge (contract: `docs/design/nop-platform-knowledge-governance-design.md` §2.3 + §3; modules `packages/kms-search/src/evidence.ts`, `packages/kms-search/src/code-anchor.ts`, `packages/kms-search/src/deepsearch/`).

- **`nop-code:` evidence scheme**: `parseEvidenceUri` accepts `nop-code:<symbolId>` (parse-only safety: non-empty, no whitespace/control characters, no percent/fragment/query syntax, no traversal segments); the `analyzed://` shape is unchanged, and the scheme family is a discriminated union (`AnalyzedEvidenceUri | NopCodeEvidenceUri`). `resolveEvidenceUri` routes `nop-code:` URIs through the anchor seam; with the external resolver absent they return `UnresolvedEvidence` naming the absent nop-code surface — there is no silent success path for the scheme.
- **Anchor resolution (`code-anchor.ts`)**: contract is ko_id → the object's stored anchor refs → resolution result. nop-code GraphQL is reachable ONLY through the named `NopCodeResolver` seam (`lookupSymbol(ref)`); the seam additionally carries optional `callers` / `callees` / `subtypes` relation methods (M2-WI9, audit E-9d): each returns `{found, ref, relations[]}` with `{direction, symbolId, qualifiedName, approx}` rows, and an absent method means the relation surface is absent — callers treat it as an honest miss, never a fabricated answer. A default local implementation over the `analyzed/erp-codegraph` nop-code export (`createLocalCodeGraphResolver` in `packages/kms-search/src/local-code-graph.ts`) resolves symbols by id or qualified name (the `nop-code:bean:<FQCN>` anchor shape joins by qualified name) and reports callers/callees from `calls.ndjson` and subtypes from `inheritances.ndjson` join-only — no source parsing — with `approx: 'exact'` id joins and an mtime-keyed cache; it is opt-in at the seam boundary, and the shipped default stays `null` (no code path auto-wires it), i.e. degraded **absent fingerprint mode** — `fingerprintState: 'absent'`, `confidence: 'heuristic'`, the anchor keeps working as a weak reference, and no stub resolver exists anywhere in the shipped path (tests inject stubs at the seam boundary only). The design §2.3 three-state surface `absent | matched | stale` is defined in full: with a live seam, a stored `graphFingerprint` equal to the live fingerprint resolves `matched`/`exact`, a mismatch resolves `stale` (reported, never silently re-linked), and an anchor without a stored fingerprint stays heuristic. `vfs:` refs resolve per scheme (T8) through the sibling `ResourcePathResolver` seam (`lookupResource(ref)` → `{found:false} | {found:true, path, resourceHash?}`, shipped default `null`): a missing resolver or a miss is an honest `unresolved`, a hit without a comparable fingerprint on either side is `degraded` (`fingerprintState: 'absent'`), and equal/unequal `resourceHash` resolves `matched`/`stale`. Unresolvable outcomes (unknown ko id, live symbol miss, unresolvable refs) surface through the existing `UnresolvedEvidence` channel with truthful reasons. `KnowledgeObjectStore.resolveAnchors(id, { resolver, resourcePathResolver })` is the store-level delegation entry; resolution logic lives only in `code-anchor.ts`.
- **deepsearch `cross-code-graph` node**: registered in the shared kernel `NodeName` and wired at the same position in BOTH engines — after `retrieve`, before the synthesis tail and its `verify` node (langgraph `graph.ts` conditional edges and the shared `routeAfter`; the sequential loop routes identically). The node is deterministic (zero LLM calls): it collects candidate ko ids from object-targeted evidence (`ko/<type>/<id>` docs, capped per execution), resolves their anchors through `code-anchor.ts`, and is budget-constrained by the existing `max-llm-calls`/`wall-clock-ms` accounting — an exhausted budget skips the node cleanly without failing the chain, and a wall-clock overrun mid-node keeps what was gathered as a soft budget stop. With no object store or no anchor candidates the node is a deterministic no-op; in absent mode it marks the run `degraded: ['code-graph-absent']` so the degradation is visible, never silent.
- **Gap passthrough**: code-graph gaps returned by the resolution (unresolved anchor refs with their truthful reasons) are attached to the run state VERBATIM as `codeGraphGaps` and projected into the result envelope as `code_graph_gaps` — never swallowed, never summarized away.
- **Upgrade path**: the fingerprint states `matched`/`stale` are typed but unreachable while the external nop-code `getGraphFingerprint` surface (nop-entropy deep-analysis WI10) is absent; the WI10 client plugs into the `NopCodeResolver` seam and activates them without re-shaping `code-anchor.ts`, the evidence scheme, or the deepsearch node.

## Traceability Anchors (WI7)

The design §2.4 chain — requirement —implements→ anchor(code-symbol) ←verifies— test-result, plus derived-from legs — is derived and validated over stored knowledge objects by the internal module `packages/kms-search/src/traceability.ts` (contract: `docs/design/nop-platform-knowledge-governance-design.md` §2.3 + §2.4). This is an internal traceability API only: no HTTP, router, MCP, openapi, or `/v1` surface exists here; the WI8 plan wraps these exports in query endpoints without logic moves.

- **Chain query (`traceabilityChain(store, requirementId, opts?)`)**: returns the honest envelope `{ requirementId, requirementKey?, versionState, chain, gaps, coverage, fingerprintState, verification, acceptanceRefs? }` over the `{resolver, resourcePathResolver}` seam pair (both default `null`). Chain legs cover outgoing `implements`/`derived-from` links of the requirement, incoming `verifies`/`derived-from` links, and the requirement's stored anchors of EVERY kind (resolved through the WI6 `code-anchor.ts` surface plus the T8 resource-path seam; anchor legs are named `<anchorKind>-anchor` — `code-symbol-anchor`, `resource-path-anchor`, and likewise for `biz-method`/`orm-field`, which have no resolver and present `unresolved`; `implements` links targeting an anchor ref compose the same per-scheme resolution). Legs merge per logical key `(direction, source.id?, type, to)` in every direction: one merged leg unions the evidence, and `resolved` is true when any matching link resolved — an unresolved write still reaches `gaps` link by link, and coverage stays deduped per `(type, to)`, independent of the evidence count (T7, `docs/design/requirements-traceability-design.md` §4.1). Every leg carries `evidenceRefs: string[]` — always present, UTF-8-sorted and deduped, `[]` when the leg has no evidence — aggregating ALL distinct evidence of its matching links; the legacy `evidence?: string` field remains as the `evidenceRefs[0]` projection for old consumers. `coverage.implemented`/`coverage.verified` are derived from real legs only — a degraded (uncomparable-fingerprint) anchor still counts as implemented because the reference exists; only a missing or unresolvable leg flips the boolean, so a link-level `vfs:` ref with no resolver is an `unresolved-link` gap and never sets `implemented`. T2 source consistency (requirements-traceability-design §5.2(3)): a resolved `verifies` link counts toward `coverage.verified` ONLY when its source object is `type=test-result`; any other source type produces an `unresolved-link` gap and never contributes — the verdict derives from the resolved test-result verifier set after the full traversal, so it is independent of link traversal order. `verification` (§5.2(2)) is `{ tests: [{ objectId, outcome, acs, rawEvidence }], outcomes: { passed, failed, skipped, unknown } }`: `tests[]` holds the resolved `test-result` verifiers deduped by `objectId` (multiple verifies links from one object appear once — link evidence lives in the chain-leg `evidenceRefs`), UTF-8 sorted; v1 objects project their normalized body fields, legacy (non-v1) objects map to `{outcome: 'unknown', acs: [], rawEvidence: bodyHash}` (the body blob hash); `outcomes` counts over `tests[]`. `coverage.verified` semantics are unchanged: `verified=true` means a resolved test-result verifies link exists, never that tests passed — consumers must read `verification` for outcomes. `versionState` maps every object exhaustively over the shared T1 version resolver: `unversioned` (no `logicalKey`), `conflict` (member of a conflicted accepted candidate set), `current` (the unique acyclic accepted vertex), `historical` (accepted/superseded under a key), `unaccepted` (everything else); `requirementKey` echoes the object's logical key when present. `acceptanceRefs` (T6, requirements-traceability-design §2.3) echoes the requirement's declared acceptance denominator verbatim from its object metadata (`[{ref, verification ∈ automated|manual}]`, UTF-8 sorted) so callers can check the AC denominator; the field is absent when the requirement declares no sidecar — absence is never faked with an empty array. A nonexistent requirement id is the single error case (caller mistake); a chain with missing legs is never an error.
- **Gap taxonomy**: a closed union `unimplemented | untested | unresolved-link | degraded-anchor`; each gap carries the missing/degraded leg (typed link type or the anchor leg), its expected target class, and a truthful reason. Missing legs are query results, not errors (design §2.4); the taxonomy may extend additively for WI9 report kinds, and WI8 may map `degraded-anchor` onto its own surface kinds (the design §3 `stale-anchor` kind stays WI8 scope).
- **Absent fingerprint mode**: the shipped state composes anchors in degraded absent mode only — `fingerprintState: 'absent'`, heuristic confidence, `ABSENT_RESOLVER_REASON` verbatim in the gap reasons. No code path reports a `matched` fingerprint while the external resolver is absent; `matched`/`stale` activate solely through the live WI10 seam client, exactly as in `code-anchor.ts`.
- **Evidence-backed links**: `writeEvidenceBackedLink(store, fromId, link, evidenceText)` stores the evidence text as a content-addressed blob (`packages/kms-search/src/blobs.ts`) and writes the typed link with `evidence: <blobRef>` through the WI3 `addLink` write path; content-hash dedup is inherited from both layers.
- **Version resolution (`resolveRequirementVersion(store, logicalKey)` / `requirementVersionState(obj, store)`)**: the ONE resolver shared by the query faces and the report rowsets (contract: `docs/design/requirements-traceability-design.md` §2.2(4)). Candidates are `type=requirement ∧ status=accepted ∧ same logicalKey`; the partial order is the resolved `supersedes` transitive closure over the candidate set. No cycle plus exactly one vertex selects it; any cycle (`supersedes-cycle`) or ≠1 vertices (`multiple-accepted-vertices`) is a `logical-key-conflict` over ALL candidates — never a `capturedAt`/hash tiebreak. An empty candidate set distinguishes `no-accepted-version` (non-accepted versions exist) from `not-found`. A `vfs:<path>#<section>` string is syntactically a key with no candidates — it resolves as `not-found` and is never stored as a `logicalKey`.
- **Producer enrichment**: plan and workitem objects minted by the WI2 adapters carry exactly one `resource-path` anchor `vfs:<repo-relative source path>` (`confidence: 'heuristic'`, no fingerprint) pointing at their own source file; requirement and governance-state objects stay anchor-free. Because `canonicalIdentity` deliberately excludes anchors, re-capture derives the same ko id and enrichment lands on already-stored rows through the strictly-additive `KnowledgeObjectStore.addAnchor` accessor (the anchor-side sibling of WI3's `addLink`, idempotent per kind+ref+fingerprint+confidence) — dedup identity is unchanged, and objects stored before enrichment gain their anchor on the next capture instead of minting new ids.

## Traceability Navigation (WI8)

The WI7 chain API is exposed as three canonical operations on the `/r/` surface (design
`docs/design/nop-platform-knowledge-governance-design.md` §3), with `/v1/traceability/*` as
forward-only compatibility adapters (the wire contract lives in
[api-response-conventions.md](api-response-conventions.md) §3):

- **`NopKmsSearchApi__traceability`** (`GET /v1/traceability/requirement`, with the frozen
  by-id `GET /v1/traceability/requirement/{id}` kept for version-id lookups): flat arguments
  accept EXACTLY ONE of `requirementId` (a ko_ version id) or `requirementKey` (a logical
  key resolved through the shared version resolver) — both present or both absent is
  `nop.err.kq.search.invalid-parameter` with `errors.field: "requirementId/requirementKey"`.
  Success returns the honest envelope `{requirementId, requirementKey?, versionState, chain,
  gaps, coverage, fingerprintState, verification, confirmation, reviewState}`; a resolved key echoes `requirementKey` and returns the
  selected accepted version's `requirementId`. No candidate is `nop.err.kq.doc.not-found`
  (a non-accepted record adds `errors.state: "no-accepted-version"` — drafts are never
  guessed into answers); an ambiguous key is the registered
  `nop.err.kq.traceability.ambiguous-key` with `errors.candidates[]` (UTF-8 sorted) and
  `errors.reason` (`multiple-accepted-vertices | supersedes-cycle`). The `/v1` query adapter
  maps the conflict to HTTP 409, parameter errors to 400, unknown/no-accepted to 404.
- **`NopKmsSearchApi__traceabilityGaps`** (`GET /v1/traceability/gaps?kind=...`): builds
  the T1 keyed rowset (design §2.2(6)) and reports
  `{requirements, total, kinds, conflicts, unresolvedKeys}`. Keyed groups collapse to one
  row for their uniquely resolved accepted vertex; key-less requirements keep the baseline
  one-row-per-object shape; accepted historical (non-current) versions stay out of the
  rowset. Each row is exactly
  `{requirementId, requirementKey?, versionState, coverage, gaps, fingerprintState,
  reviewState, confirmationState}` — `reviewState`/`confirmationState` are the T3
  derivation (see "Human confirmations (T3)" below): `confirmationState` equals the row
  requirement's `confirmation.state` (`confirmed | partial | unconfirmed | conflict`,
  conflict first) and `reviewState ∈ current | pending-review | unconfirmed | conflict`.
  Conflict groups land in the top-level
  `conflicts: [{logicalKey, candidateIds, reason}]` (UTF-8 sorted by `logicalKey`) and
  keys with stored but non-accepted versions in
  `unresolvedKeys: [{logicalKey, state: "no-accepted-version", objectIds}]`; `total` is
  `requirements.length` and `kinds` is unchanged. The optional flat `kind` filter binds to
  the WI7 closed union (`unimplemented | untested | unresolved-link | degraded-anchor`);
  "which requirements lack tests" reads `coverage.verified=false` or `kind=untested`.
- **`NopKmsSearchApi__symbolTrace`** (`GET /v1/traceability/symbol/{ref}`): flat required
  `ref` (`nop-code:`/`vfs:` anchor ref or ko id) → reverse report
  `{ref, objects[], total, fingerprintState, gaps[]}` over typed links pointing at the ref
  and stored anchors carrying it. Stored-anchor legs resolve through the same
  `nopCodeResolver`/`resourcePathResolver` seam pair as the chain query (option keys,
  both default `null`) and carry `anchorKind`, `anchorStatus` (`matched | degraded | stale
  | unresolved`), `reason`, and the `<anchorKind>-anchor` leg name; `resolved` is false
  exactly for `unresolved` — never the old unconditional `resolved: true`. `gaps` is
  ALWAYS present: an unresolved stored anchor produces an `unresolved-link` gap and a
  degraded one a `degraded-anchor` gap (stale produces no gap but shows
  `anchorStatus: 'stale'` and aggregates `fingerprintState: 'stale'`). `fingerprintState`
  aggregates the real stored-anchor states (`stale > matched > absent`, `absent` when the
  ref has no stored anchor). A ref nothing references is an empty `objects` array with
  HTTP 200 and `gaps: []` — the negative answer to "which code has no requirement" stays
  queryable, never a 404.

*Impact analysis (T4, requirements-traceability design §5.5).*

- **`NopKmsSearchApi__impactAnalysis`** (`GET /v1/traceability/impact?refs=<percent-encoded>&refs=<...>&depth=`):
  canonical request `{ refs: string[], depth?: integer }` — `refs` entries must each be a
  non-empty `nop-code:<symbolId>`, `vfs:<path>` or `artifact:<nodeId>` string (the WI5
  artifact-graph node id, joined verbatim after the `artifact:` prefix); the accepted set is deduped and
  UTF-8 sorted and echoed as `refs`. An empty array, a foreign scheme (including
  `ko_`/`requirement:`) or a non-string entry is `nop.err.kq.search.invalid-parameter`
  with `errors.field`; `depth` is an integer 1..3, default 1, with the same error code
  outside the range. Format-legal refs that match nothing or resolve unresolved land in
  `gaps[]` with HTTP 200, never as parameter errors. Affected requirements follow the
  five traversal rules (stored anchor non-unresolved → `via.kind: anchor`; `implements`
  targeting exactly the ref → `via.kind: implements`; `implements` targeting a ko object
  carrying the stored anchor → `via.kind: implements` + `sourceObjectId`; an object
  carrying the stored anchor with an `affects` link to a requirement → `via.kind:
  affects` + `sourceObjectId`; unsuccessful resolutions go to `gaps[]`). Dependents
  expand along reverse resolved `depends-on` links to `depth` layers: minimal depth per
  node, `viaRequirementId` = the UTF-8-smallest parent id at that depth, and
  `truncated=true` plus the `dependency-depth-truncated` warning when dependents remain
  unexpanded at the limit. The response is
  `{refs, affectedRequirements[], dependentRequirements[], regressionTests[], gaps[],
  dependencyCycles[][], fingerprintState, truncated, warnings[]}`: `regressionTests`
  maps every `test-result` covering affected ∪ dependent requirements through the T2
  rules (v1 fields verbatim; legacy → `{outcome: "unknown", acs: [], rawEvidence:
  bodyHash}`), deduped per objectId and UTF-8 sorted; `dependencyCycles` lists each
  elementary cycle UTF-8 sorted with the smallest id first, the list sorted by first
  element; `fingerprintState` aggregates every consulted anchor resolution
  (`stale > matched > absent`); `warnings` always contains
  `code-graph-edges-may-be-incomplete` — the surface never claims a complete impact
  set. Derivation lives in `packages/kms-search/src/impact.ts`; the canonical
  operation, the `/v1` adapter and the MCP tool wrap it with transport parsing only.
  `artifact:` refs add an additive traversal channel: the response carries
  `affectedArtifacts[]` — `{id, kind, label, depth}` rows reached from the start node over
  the artifact graph's incident edges (undirected, hop budget = `depth`, deterministic
  id order, 200-node cap) — present only when non-empty (the `unresolvedRefs` precedent),
  so responses without `artifact:` refs keep the exact pre-WI9 field set the canonical-parity
  fixture pins. The knowledge-object rules above still run over the same
  ref, so a stored anchor may reference an `artifact:` ref like any other. An `artifact:`
  ref that no artifact graph resolves (no graph configured, or the node is absent) is an
  `unresolved-link` gap in the 200 answer with a truthful reason, never an error.

All three require the `search` scope, accept flat request bodies, project the `ApiResponse`
envelope with `@selection` (unknown fields hard-fail with
`nop.err.kq.search.invalid-selection`), and wrap the `traceability.ts` exports without logic
moves — the adapters own only path/query parsing and error translation. Empty gap/object
lists are answers, never errors, and no response claims coverage "complete"; `fingerprintState`
stays `absent` until the WI10 live seam activates (`matched` is unreachable without an
external resolver).

The query service opens its own read-path `KnowledgeObjectStore` lazily, configured via
`knowledge-objects.db` / `knowledge-objects.blob-root` (relative paths resolve against the
package root; defaults match the CLI tools: `index-data/knowledge-objects.sqlite` +
`<db dir>/blobs`). An unconfigured service or an absent db file answers the honest empty
envelope — never a 503 and never a fabricated store — and reports the fact at `/health` as
`knowledgeObjects: {configured, present}`; `knowledge-objects.db: null` disables the feature
explicitly.

## Traceability MCP Tools (WI12)

The three WI8 traceability operations are also callable as read-only MCP tools on the
stdio transport, appended after the wiki tools in `tools/list` in this order:
`traceability_requirement` (exactly one of `requirementId` / `requirementKey`),
`traceability_gaps` (optional `kind`), and `symbol_trace` (required `ref`). Each tool also accepts an optional
`@selection` string argument that projects the tool's JSON output exactly like the
canonical `/r/` face; an unknown selection field is a hard JSON-RPC `-32602` error naming
the field (`nop.err.kq.search.invalid-selection` semantics).

The tool input/output schemas live in one module, `traceabilityToolSchemas()` in
`packages/kms-search/src/traceability-schemas.ts`: it maps the `/v1/traceability/*`
query parameters into MCP `inputSchema` arguments (the requirement tool uses the
`/v1/traceability/requirement` query path — `requirementId`/`requirementKey` are both
optional there, exactly-one is enforced at call time) and carries each `outputSchema`
from the `TraceabilityResponse` / `TraceabilityGapsResponse` / `SymbolTraceResponse`
shapes. The full schema set is pinned by the golden fixture
`packages/kms-search/tests/fixtures/traceability-tool-schemas.json` (byte-equality gate over every tool's
wire schema). The `derived_knowledge` tool (T5) follows the same shape: its
`inputSchema` mirrors the `/v1/knowledge/derived` query parameters and its output
schema is the `DerivedKnowledgeResponse` shape, whose `items[]` carry the additive
`unresolvedRefs` field (failed exact-reference tokens, present only when non-empty).
The `impact_analysis` tool (T4) takes a flat `string[]` `refs` argument (mirroring the
`/v1/traceability/impact` explode-form query parameter) and the
`ImpactAnalysisResponse` output shape.

The graph tools (M2-WI9, audit E-9e) sit at the end of `tools/list`:
`graph_neighbors` (`id` required; optional `depth`/`limit`/`kinds` comma-string/
`library`) and `graph_path` (`from`/`to` required; optional `maxHops`/`limit`/
`library`). Both forward to the same engine functions the canonical
`KnowledgeQueryApi__graphNeighbors` / `__graphPath` operations use
(`packages/kms-search/src/graph.ts` over `loadConfigGraph` — the merged
concept/nop/artifact graph), with the same flat arguments, defaults, and the same
not-found error when no graph is configured; the optional `library` argument resolves
through the same registry and visibility gate as the canonical face. Artifact-graph
edges in any result carry a `direction` field (`out` = stored from→to direction,
`in` = reversed); curated/nop/published edges carry none, traversal stays undirected,
and a missing endpoint or unreachable target is `found: false` / an empty result, never
an error.

The tool bodies forward to the same shared helpers behind the canonical operations
(shared T1 query core `traceabilityRequirementQueryData` / `traceabilityGapsData` /
`symbolTraceData`), so tool
output deep-equals the canonical `ApiResponse.data` envelope for the same state and
arguments. The `kind` argument binds to the frozen WI7 union
(`unimplemented | untested | unresolved-link | degraded-anchor`); an unknown kind is a
`-32602` protocol error carrying that union. An unknown `requirementId`/`requirementKey`
translates the canonical error onto the tool face; absent-store
`traceability_gaps` and `symbol_trace` answers stay honest empty envelopes, never errors.

Like the read-only wiki tools, the stdio transport carries no token/scope material and the
traceability tools are read-only: the `search`-scope requirement remains an HTTP-face
property and no MCP-side auth argument exists. Any future network-facing MCP transport
inherits this decision and must re-open it before exposing these tools beyond local stdio.

## Human confirmations (T3)

A human confirmation of a requirement / acceptance criterion is a `decision`-typed
knowledge object in the dedicated `confirmation-v1` format (contract:
`docs/design/requirements-traceability-design.md` §5.3; module
`packages/kms-search/src/confirmations.ts`, provenance namespace
`confirmation:<authority>` with `unversioned` for key-less targets). The field set is
closed: `{logicalKey, targetObjectId, targetContentHash, acRefs, verdict
(confirm|reject|revoke), actor ("human:<id>"), rationale, observedAt, evidence[],
attestation}`. `title = "confirmation :: <targetObjectId> :: <normalizedAcRefs.join(",")">`,
`status=accepted`, `capturedAt=observedAt` (taken from the review record, never the run
clock), `contentHash = sha256(canonicalJson(<contract field set>))`, and one
`derived-from → targetObjectId` link are deterministic. `acRefs` normalizes to `["*"]`
when omitted or `["*"]`, rejects `[]` and `*` mixed with concrete refs, dedupes and
UTF-8 sorts the rest, and (except `*`) must be a subset of the target's declared
`acceptanceRefs` — an undeclared ref rejects with `unknown-acceptance-ref`. A keyed
target requires an equal `logicalKey`; a key-less target requires it omitted/null (the
body uniformly writes null). The `attestation` syntax is
`<pipeline>:<runId>:<sha256>` and its `<sha256>` must equal the hash of approval-product
bytes present in the blob store. Covering a `manual` acceptanceRef (including via
`["*"]`) requires at least one `evidence` entry. Identical content dedupes; a different
`rationale`/`observedAt` mints a NEW object (history is never overwritten); re-confirming
appends a new record with a `supersedes` link to the retired record.

The ONLY write entry is the restricted CLI
`node packages/kms-search/src/ingest-confirmations.ts --input <records.json> --producer <id> [--allow <p1,p2,...>]`
(write-only: no query, no derivation output; a standalone entrypoint reusing
`packages/kms-search/src/cli.ts` parseArgs/isEntrypoint/runMain utilities). The producer must be in the operator-config
`--allow` trusted allowlist — an empty or absent allowlist rejects every record (honest
default). Each record is validated independently; a violation rejects that record with a
closed-set `reason` (registered in `docs/architecture/api-response-conventions.md`) and
never blocks the others. The canonical/MCP/`/v1` query surfaces provide NO confirmation
write operation, and AI agents must not write human confirmations or invoke the
restricted channel (requirements-traceability design §7 权限矩阵).

Every confirmation state is derived at query time from the stored objects — there is no
second status surface, no `verified.lock`, no frozen-baseline file:
`traceability.confirmation` carries `{targetRequirementId, requirementKey?, state
(confirmed|partial|unconfirmed|conflict, conflict first), confirmedRefs, unconfirmedRefs,
conflicts[] (same-scope same-observedAt different-verdict ties, never auto-resolved),
latest[] (accepted non-superseded records, (observedAt, objectId) ascending)}`, and
`reviewState ∈ current | pending-review | unconfirmed | conflict` follows §5.3(4)
(`pending-review` requires the queried object to be the current accepted vertex with a
supersedes-reachable earlier version that once held a valid confirmation for a currently
missing scope). The scope denominator is the target's declared `acceptanceRefs`, else the
requirement-level `*`. `coverage.verified` is NEVER interpreted as confirmation — the two
summaries live on separate response fields.

Trust boundary (declared verbatim in the CLI `--help` text): KMS does NOT authenticate
human identity. `actor`/`attestation` authenticity is guaranteed upstream by the source
review process / CI credentials; an agent holding a local shell that forges a trusted
producer credential can still write — a documented residual risk and process violation,
made visible through provenance/attestation trails and query output, never claimed
cryptographically unbreakable.

## Governance Reports (WI9)

A coverage/gap report is itself a first-class knowledge object of `type=governance-state`,
minted by `packages/kms-search/src/governance-report.ts` (design §4). The generator
assembles the report payload `{scope, generatedFrom, coverage: {requirements, implemented,
verified, withGaps}, requirements: [...], gaps, conflicts, unresolvedKeys, fingerprintState,
summary, evidence}` over the T1 keyed rowset (the same aggregation as
`traceabilityGapsData`: keyed groups contribute only their uniquely resolved accepted
vertex; conflict groups and no-accepted-version keys land in the dedicated channels and
are never tiebroken into coverage). Each `requirements` row is exactly
`{requirementId, requirementKey?, versionState, coverage, gapCount, fingerprintState,
reviewState, confirmationState}` — the `reviewState`/`confirmationState` pair carries the
same T3 derivation as the gaps rowset; coverage and the summary count rows only, so
conflict groups are not counted by any tiebreak. The
`gaps` array is ALWAYS present — an empty array is the honest answer for a fully-covered
store, never an omitted field — and every open item (unimplemented / untested /
unresolved-link / degraded-anchor) is listed with its owning `requirementId`. An empty
store yields the honest empty report and is minted like any other.

The evidence-citation gate (`validateReportEnvelope`) is a pure publish gate that runs
BEFORE `store.put()` — a rejection mints nothing. Its mechanical rule set: (a) `gaps` must
exist and be an array; (b) forbidden conclusion phrasing — case-insensitive matches of
`complete coverage`, `full coverage`, `no gaps`, `no missing`, `proven complete`,
`coverage is complete` — is rejected, sentence-scoped to the report's `summary` (and
`conclusion`) surfaces only, so a bare word like "complete" inside a per-gap reason cannot
trip the gate; (c) `coverage.withGaps === 0` over a non-empty requirement set requires an
empty `gaps` array, else the envelope is inconsistent and rejected. The token list is
extensible and pinned by `packages/kms-search/tests/governance-report.test.ts`.

Identity and superseding are content-addressed: report bodies are timestamp-free, so
identical store state re-derives the identical object id and dedupes (`created=false`);
changed inputs mint a new object carrying a `supersedes` typed link to the previous
same-scope report (matched by producer + deterministic title
`governance-state: traceability-report <scope>`), which stays stored and back-linked. The
graph fingerprint value (design §7 risk 4) is pinned at generation time: the value itself
— truthfully `absent` today, matching the WI8 envelope — lives in the body's
`evidence: { graphFingerprint }` block and is hashed into `provenance.contentHash` together
with the body, so identity changes if the pinned value ever changes; the pin timepoint is
`provenance.capturedAt`, which is excluded from canonical identity.

Invocation: `node src/governance-report.ts generate [--scope <s>] [--db <path>]
[--blob-root <dir>] [--repo-root <dir>] [--help]` prints the JSON envelope
`{objectId, created, deduped, gate, violations?}` and exits 0 on mint or dedupe, 1 on
usage error, 2 on a gate rejection (violations printed, nothing minted) or derivation
error. Unlike the WI11 feed there is no merge window: generation is derived-state
recomputation and content addressing already makes repeated invocations dedupe. Reports
are queryable through the existing object index (`store.list({ type: 'governance-state' })`);
no new HTTP or MCP surface exists for them.

## Console Traceability Views (WI10)

The React console renders the WI8 traceability envelopes as one tabbed section
(`packages/kms-search/web/src/components/traceability.jsx`, mounted below the main
query column in `main.jsx`; stable DOM id `traceability`). All data flows through the
single `api.js` adapter: the `OPERATION_BY_PATH` table maps `/v1/traceability/requirement/…`,
`/v1/traceability/gaps`, and `/v1/traceability/symbol/…` to the canonical
`NopKmsSearchApi__traceability` / `__traceabilityGaps` / `__symbolTrace` operations, so
`RPC_MODE=canonical` works without component changes (a trailing path segment becomes the
flat canonical parameter, and query strings such as `?kind=` travel to the `/r/` face).

- **Requirement map**: a requirement id input fetches
  `/v1/traceability/requirement/{id}` and renders the chain as a three-point linkage
  (requirement → implementation symbol anchor → verifying test result) grouped by
  `leg`/`direction`, each leg showing resolved yes/no state. An unknown id renders the
  server's `not-found` message inline — the single WI8 404, never a fabricated chain.
- **Coverage matrix**: one row per requirement from `/v1/traceability/gaps`; cells show
  `implemented`/`verified` as yes/no derived from real legs only, plus a count per gap
  kind and the row's `fingerprintState`. The kind filter re-requests with `?kind=`.
- **Gap board**: exactly the four WI7 kinds (`unimplemented | untested | unresolved-link |
  degraded-anchor`) as kanban columns with counts in the headers; cards carry the
  requirement id, gap `reason`, and `expectedTarget` where present.

The coverage matrix and gap board consume the same `fetchGapsReport` response (one fetch
per report; switching between those tabs never re-requests). Honest-envelope discipline
is UI-visible: an absent knowledge-object store answers the empty report and the section
shows an explicit "no knowledge-object data — nothing ingested yet" state with the tabs
disabled; request errors surface the server's `msg` verbatim; no surface emits a coverage
"complete" claim; and wherever an anchor contributes to `implemented: yes` while
`fingerprintState` is `absent`, a visible marker states the fingerprint is absent.
Code-symbol anchors render as links built by the exported `workbenchUrl(ref,
fingerprintState)` helper: `<WORKBENCH_URL_BASE>/symbol/<ref>`, with the `fingerprint`
query param appended only for non-absent states (the shipped `absent` mode emits no
param, and the link carries an `absent-fingerprint` badge with a tooltip documenting that
fingerprint deep-linking activates only when the external nop-code workbench seam lands;
`WORKBENCH_URL_BASE` is a documented placeholder until that delivery — swapping the one
constant value is the whole migration). KMS links to the workbench; it does not replicate
the code-graph UI.

## Java Migration Contract (WI13)

The canonical operations migrate to nop GraphQL BizModel beans one-by-one under the contract in
`docs/design/nop-kms-bizmodel-mapping.md`: it maps every operation in the §3 registry of
`docs/architecture/api-response-conventions.md` to a BizModel class and method
(`@BizQuery`/`@BizMutation`), a flat request bean, a `@selection`-projectable response bean, a
required scope, and the registered `nop.err.*` codes, honoring the `ApiResponse` envelope
(success `status=0` data-only; failure `status=-1` + `code`/`msg`). During the migration REST
`/v1/*` and MCP stay compatibility shells that forward internally to the same engine and add no
derivation logic; a migrated operation keeps the identical wire so the TypeScript and Java servers
are interchangeable per operation. The acceptance gate for each migrated operation is the
language-neutral conformance suite run with `KQS_CONFORMANCE_BASE` pointed at the Java endpoint;
no Java source exists in this repository, and nop-entropy's own `mvnw` build remains the Java-side
verification surface.

## Knowledge Store Seam (WI14)

The knowledge-object domain sits behind the coarse-grained `KnowledgeStore` interface
(`packages/kms-search/src/knowledge-store.ts`), derived from the live consumed surface of
`KnowledgeObjectStore` and organized under the design §6 verbs: **get** (`get`/`has`), **put**
(`put`/`setStatus`/`addLink`/`addAnchor`), **query** (`list`/`listByAnchorRef`), **graph**
(`resolveAnchors`), plus lifecycle `close()` and the shared content-addressed `blobs` channel.
`count()` is deliberately outside the interface contract — it has no external consumer and stays
a concrete-class accessor of the SQLite implementation. `KnowledgeObjectStore` satisfies the
interface structurally with zero method-body changes (compile-time assertion in
`packages/kms-search/tests/knowledge-store-seam.test.ts`, mirroring the WI16
`Store implements StorePort` pattern).

`openKnowledgeStore(dbPath, blobRoot, impl?)` is the single construction point for the
knowledge-object domain; it defaults to the SQLite `KnowledgeObjectStore` and accepts an explicit
implementation factory, so a nop-entropy platform-persistence backend is injectable without
touching any consumer. The acceptance contract for any such second implementation is the identical
parity suite in `packages/kms-search/tests/knowledge-store-seam.test.ts`, which drives only the
interface and pins:
put idempotence on the content-addressed id, get/has honest misses, unresolved-link honesty
(self-link and missing target kept with `resolved=false`, never a throw), `setStatus`
update-not-mint, `addLink`/`addAnchor` idempotence, `list` filters with `linkTarget` dedup,
`listByAnchorRef`, and degraded absent-mode `resolveAnchors` without an injected resolver.

`StorePort.db` deprecation path (measured by `packages/kms-search/scripts/check-store-seam.mjs`
and its registered baseline, live 83 direct `.db.prepare`/`.db.exec` sites outside
`packages/kms-search/src/store.ts`):

- The adapter keeps its single SQLite handle in a private field; `Store.db` is a public
  getter for the deprecated escape hatch only. The typed surface carries the chunk read
  paths the service needs (`chunkCount`, `chunkByTextHash`, `chunkNeighbors`), embedding
  bookkeeping (`pendingEmbedChunks`, `markEmbedded`, `purgeEmbedCache`), and a nested-safe
  `transaction` (a SAVEPOINT inside an outer transaction), so consumers never need the raw
  handle for those operations.
- Knowledge-object domain — the 17 direct-SQL sites inside
  `packages/kms-search/src/knowledge-objects.ts` (its private
  `this.db` handle over the `knowledge_objects`/`knowledge_object_links`/
  `knowledge_object_anchors` tables) are exactly what this seam encapsulates: ko-domain consumers
  never see raw SQL, and the interface above is what a platform-persistence implementation
  reproduces. The 17 sites stay where they are until the successor plan migrates them through the
  seam.
- Chunk-index domain — the 23 src sites (`packages/kms-search/src/search.ts`,
  `packages/kms-search/src/deep.ts`,
  `packages/kms-search/src/deepsearch/nodes-deterministic.ts`,
  `packages/kms-search/src/deepsearch/retrieve.ts`, `packages/kms-search/src/http.ts`,
  `packages/kms-search/src/mcp.ts`, `packages/kms-search/src/wiki.ts`,
  `packages/kms-search/index.ts`) **stay on `StorePort.db` in this slice's scope**; each
  migrates to typed `Store` methods or a future domain interface only when its own work item
  touches that file.
- Out of scope with recorded reasons: `packages/kms-search/src/deepsearch/jobdb.ts` (7 sites —
  its own job database, a deepsearch work-item concern), `packages/kms-search/src/vecpack.ts` +
  `packages/kms-search/tests/vecpack.test.ts` (5 sites — vector-pack export tooling,
  chunk-index side), and the test-fixture sites (27 in the remaining 8 chunk-index test files +
  4 in `packages/kms-search/tests/knowledge-objects.test.ts` — fixtures driving stores
  directly, not consumers of the seam).
- Lint convergence for the sites above: `packages/kms-search/eslint.config.js` declares
  file-scoped `@typescript-eslint/no-deprecated: off` for `tests/**/*.ts` and `vecpack.ts`
  (each with its reason comment). The override changes no runtime code and no seam count;
  the deprecation stays visible to production consumers who must not use the handle.
  Migrating those fixture/export sites through the seam is the recorded successor.

The seam baseline is the non-regression gate: growth beyond the registered count requires an
explicit `check:store-seam:update -- --reason "<decision>"` re-registration.

## Unified Graph Query Surface (WI15)

The unified query surface joins two authorities through anchor refs ONLY: the KMS object graph
(knowledge authority, `packages/kms-search/src/graph.ts`) and the nop-code graph (code
authority, external nop-entropy deep-analysis WI8/WI10), joined through anchor refs resolved by
`packages/kms-search/src/code-anchor.ts` at the named `NopCodeResolver` seam. The two graphs
are never physically merged into one table or store; each keeps its own authority and its own
fingerprint (design §6). The composition surface is
`packages/kms-search/src/unified-graph.ts` (`unifiedGraphQuery`): input is a ko id plus the
seams (`objectStore`, an optional injected `NopCodeResolver`) and an optional KMS `LoadedGraph`
with a target node id; the module composes existing exports and duplicates no resolution or
graph-walk logic. The envelope:

- **`kmsGraph`** — the KMS-side graph result as produced by the existing `graph.ts` neighbor
  surface (`node`/`nodes`/`edges`/`truncated`), unchanged; null when no graph is supplied or
  the target node is missing, in which case a `graph-node-miss` gap explains why — never a
  fabricated subgraph.
- **`anchors`** — per-anchor resolution status and `fingerprintState` from `code-anchor.ts`,
  plus per-result fingerprint provenance (design §7 risk 4): every resolution carries
  `provenance.fingerprintState` always, and `provenance.graphFingerprint` ONLY when a live
  resolver produced that value at query time.
- **`codeGraph`** — code-graph-side results (`symbolPath`, live `graphFingerprint`, and for a
  stale mismatch both the stored and live values) present ONLY when an injected resolver
  produced them; absent mode contributes no code-graph segment.
- **`fingerprintProvenance`** — envelope-level provenance: `fingerprintState` always; the
  fingerprint value only when live matched resolutions observed one identical value. No code
  path reports `matched` — or any fingerprint value — without a live resolver behind the seam
  (design §7 risk 4; `docs/design/nop-kms-bizmodel-mapping.md` §8).
- **`gaps`** — the honest channel: unresolved anchors, `degraded-anchor` as a typed gap never
  an error (mapping doc §8), the absent-mode `ABSENT_RESOLVER_REASON`, and KMS graph misses;
  nothing is swallowed or converted to an error.
- **`degraded`** — machine-readable degradation tags (`code-graph-absent` in the shipped
  default), mirroring the WI6 deepsearch node.

The shipped default is degraded absent mode: with `resolver` unset or null the envelope reports
`fingerprintState: 'absent'`, carries no fingerprint values and no code-graph segment, and
routes the missing surface through the truthful `ABSENT_RESOLVER_REASON` in the gaps channel —
a typed result, never an error. There is no stub, fake, or auto-configured resolver anywhere in
the shipped path. Reopen trigger: when the external nop-entropy WI8 symbol query surface and/or
WI10 `getGraphFingerprint` land, the live client plugs into the existing `NopCodeResolver` seam
and `matched`/`stale` activate without reshaping this contract; the unified surface stays an
internal typed module until then (canonical `/r/` exposure is successor scope).

## State-Machine Proof-Surface Registration (proof-completion WI15)

The state-machine proof surface is registered as knowledge objects through the standard WI1
write path, offline, by `packages/kms-search/scripts/ingest-state-machine-chain.mjs`
(registration contract: `docs/plans/nop-platform-proof-completion/2026-12-20-wi15-knowledge-registration-plan.md`). Per erp guard-table Bean (105) it registers four object classes:
`requirement` (title = Bean FQCN, Java-source sha256 provenance, a self-assigned
`nop-code:bean:<FQCN>` code-symbol anchor — absent fingerprint + heuristic confidence, NOT
a nop-code fingerprint — and the `implements` link onto that anchor), the model artifacts as
`design` objects (103 D-driven generated `.fsm.xml` + 4 handwritten models mapped through the
explicit host-Bean table inside the script; `derived-from` → the requirement), one
`test-result` per Bean carrying TWO `verifies` links (→ the requirement ko id — the leg
`traceabilityChain` counts for `coverage.verified` — and → the anchor ref for reverse
symbol-trace lookup), and `analysis-finding` objects for the 64 proof-FAIL verdict entries
(WI13 failset baseline) plus the four guard-table reconcile summaries, each `affects` → the
mapped requirement. Object ids are content-addressed, so a re-run over unchanged inputs
dedupes to zero mints. Registration order is requirements-first (ko links resolve only
against ids that exist at write time), and the store is written only while the serve process
is offline. Acceptance runs `packages/kms-search/scripts/verify-state-machine-chain.mjs`:
offline write → serve on the dedicated non-default port with `embedding.adapter: none` →
`/health` `knowledgeObjects.present=true` → per-requirement chain assertions (implements leg
present, `implemented` and `verified` true for 105/105) → the full `/v1/traceability/gaps`
response written verbatim into `docs/logs/2026/12-20-wi15-gaps-verbatim.json` (the shipped
absent-resolver mode reports the expected 210 `degraded-anchor` gaps, two per requirement).
The self-assigned `nop-code:bean:<FQCN>` symbolIds must be aligned against real nop-code
CodeSymbol ids when the nop-code export work item lands (roadmap WI17 candidate); until then
every anchor is honestly `absent` + `heuristic` and `fingerprintState` stays `absent`.

## Query Pipeline

A query is executed as an ordered pipeline of replaceable stages:

1. **Understand** — glossary canonicalization, bilingual expansion, concept-map neighbours, intent/aspect extraction.
2. **Recall** — one or more channel adapters return ranked candidates.
3. **Fuse** — combine channel rankings.
4. **Rerank** — cross-encoder, LLM listwise, decision-model evidence scoring, or deterministic composite.
5. **Diversify** — MMR or DPP de-redundancy.
6. **Provenance** — hydrate source positions, page numbers, hashes, and citation labels.

### Query Understanding and the Domain Glossary

The Understand stage consumes the domain glossary ([extracted/domain/glossary.yaml](../../extracted/domain/glossary.yaml), schema `glossary.yaml v1`). The shipped glossary carries bilingual `en` + `zh-Hans` term entries in three categories: message (`0100`), IBM i CL commands (`cl-*`), and a nop-platform terminology pack (`nop-*` ids, category `nop-platform`) covering XDSL, Delta, BizModel, Flux, xmeta, orm, and VFS, each with raw-token variants (`view.xml`, `xbiz`, `flux.json`, `orm.xml`, ...). Matching is longest-surface-first over en/zh-Hans/variants under NFKC + lowercase normalization (module `packages/kms-search/src/glossary.ts`); a hit appends cross-language expansion branches to the FTS match and feeds the rerank keyword feature, gated by `domain.glossary.use-for` and capped by `search.queryUnderstanding.max-expansions`. A miss — any query matching no glossary surface, or the glossary disabled or missing — is a strict no-op that leaves the response byte-identical (design §7 risk 3: missing terms degrade to raw retrieval); retrieval-side semantics are unchanged by the nop pack.

FTS query construction keeps the whole-query phrase branch, ORs whitespace-separated terms of at least three characters (dropping common English function words, but not normative words such as shall/should/may/not), and for CJK runs adds at most 12 overlapping three-character windows (the FTS5 trigram minimum). The phrase branch preserves exact-wording precision; the term/window branches keep a reworded query from missing entirely.

Channel adapters:

| Channel | What it returns |
| --- | --- |
| `fts` | BM25/FTS5 lexical hits |
| `vector` | cosine hits from the stored embedding index |
| `graph` | typed concept-map neighbours |
| `decision` | decision-model evidence judgments (for example Jev `/systemone` or `/decisions`) |
| `llm-context` | LLM-assisted passage scoring where the provider supports it |

Fusion strategies are pluggable; the default is weighted RRF normalized to `[0,1]`. Rerankers are pluggable; the default is the deterministic composite score, with cross-encoder, LLM listwise, and decision-model evidence scoring as opt-in adapters. MMR's relevance term is the score the caller ranks by: after a rerank stage it is the reranked score, not the earlier fusion score. A cross-encoder response that scores fewer than half of the requested candidates is rejected as a whole and falls back to the deterministic composite instead of treating missing scores as zero.

Deterministic deep search remains the default deep path: seed pass, pseudo-relevant seed set, term expansion, follow-up passes, weighted RRF fusion, and neighbour repair. It never calls a model.

## Query Options and Profiles

Configuration resolves in this order, later winning:

```text
request override  >  library profile  >  named option bundle  >  global default
```

Per-request options include: library selection, channel enablement, channel weights, candidate factor, limit, filters, chunk kinds, rerank mode, MMR lambda, deterministic deep settings, AI deep preset and budget, citation policy, explanation/debug depth, language, and timeout.

Per-library options include: default option bundle, allowed channels and rerankers, default filters and kinds, indexing options (chunk size, overlap, tokenizer, embedding model), domain artifact paths, and access scope.

Named option bundles are versioned presets such as `fast`, `precise`, `deep`, and `citation-strict`. They are plain configuration fragments, not code.

Every option is whitelisted and validated. Unknown keys fail at startup or request validation; a switch that validates but does nothing is forbidden.

## AI Analysis Layer

`AnalysisProvider` is the seam for query-time intelligence:

```ts
interface AnalysisProvider {
  readonly id: string;
  analyze(request: AnalysisRequest, context: AnalysisContext): Promise<AnalysisResult>;
}
```

Provider kinds:

- **deterministic** — the existing pseudo-relevance-feedback deep search; no model.
- **langgraph** — the existing multi-round planning/retrieval/synthesis graph.
- **sequential** — the dependency-free fallback engine.
- **decision-model** — a typed-decision service used as an evidence judge or multi-hop ranker (Jev-compatible `/systemone` or `/decisions`).
- **external** — a remote agent or hosted analysis service behind an adapter.

An `AnalysisProfile` is attached to a library: enabled providers, model endpoints, prompt set, budget, concurrency, citation and verification policy, output schema, and coverage-ledger policy. A request may select a provider and override individual budget fields; it cannot exceed the library's access policy.

Analysis jobs use a separate job database, journaling, replay safety, streaming, cancellation, and explicit coverage gaps. LLM and decision-model failures degrade to the deterministic provider for the request; the response names the provider that actually ran.

## Surfaces

- **Discovery**: the service follows `docs/architecture/service-discovery-convention.md`: every public operation is declared once in a single operation registry (`packages/kms-search/src/api-catalog.ts`), and both public `GET /v1/capabilities` (capability document: endpoints with per-endpoint `usage` and an executable `example`) and `GET /openapi.json` (OpenAPI 3.1) are pure projections of that registry. The legacy `GET /api` catalog and the frozen legacy OpenAPI 3.0 document `GET /v1/openapi.json` are removed; discovery is served by `GET /v1/capabilities` and `GET /openapi.json` only.
- **Canonical RPC**: `/r/{BizObj}__{method}` with an `ApiResponse` envelope and `@selection` field projection, defined in `docs/architecture/api-response-conventions.md`. This is the contract a future Java implementation must satisfy; no Java server exists in this repository. `__graphNeighbors`/`__graphPath` accept an optional `library`; when present the curated map is merged with `<libraryCorpusRoot>/graph-published.yaml` and filtered to `edge.library === library || edge.library == null`, so no cross-library edges leak.
- **REST `/v1`**: search, deep search, graph, chapter, document map, libraries, option bundles, explanation, and citation resolution. Old unversioned routes stay frozen byte-compatible; new fields live only under `/v1`. Both are adapters over the canonical operations.
- **MCP**: `search`, `deepsearch`, `domain`, `chapter`, `stats`, plus library, explanation, wiki, and traceability tools. Each tool maps to a fixed `@selection` over a canonical operation; the traceability tools are described in [Traceability MCP Tools (WI12)](#traceability-mcp-tools-wi12).
- **Answer synthesis**: `NopKmsSearchApi__synthesize` turns retrieved evidence into one answer with `compact` / `refine` / `tree` modes, validates `[n]` citations against the evidence actually used, and exposes the evidence ledger through `@selection`. It is an opt-in LLM operation; deterministic search stays the default.
- **Console**: faceted search, library and profile pickers, document reader, citation navigation, and explanation trace. Index mutation stays a CLI/admin concern. All console AJAX goes through the single `packages/kms-search/web/src/api.js` adapter (`jfetch` / `rpc`), which unwraps `ApiResponse`, attaches `@selection` and auth, and throws nop-style `KqsError`; no component calls `fetch` directly, so the Java cutover changes one adapter switch (`RPC_MODE=canonical`), not each component.

`SearchHitBean` carries optional structural attributes selected by `@selection`: identity/location, `textSnippet`, full `text`, full `chapterText`, AI metadata (`summary`, `keywords`), `neighbors`, image refs, typed graph, deepsearch evidence, and explanation fields. Downstream analysis requests `text` or `chapterText` explicitly; snippet-only clients keep the legacy payload. `@selection` never changes the search space, only the returned DTO graph.

The legacy wire contract (golden.test.ts + fixtures/golden-legacy.json) was removed with the M2-WI2 zero-compat cleanup — the canonical face's wire contract is locked by `packages/kms-search/tests/conformance.test.ts` (+ `packages/kms-search/tests/fixtures/conformance-cases.yaml`) and the pre-rename parity lock (`packages/kms-search/tests/canonical-parity.test.ts` + `packages/kms-search/tests/fixtures/canonical-parity.json`). Conformance for the Java migration compares `ApiResponse.data` of each canonical operation after applying `@selection`.

## Customization Q&A Evidence Surface (C4-WI11)

The customization Q&A skill (`.agents/skills/nop-customization-qa/SKILL.md`) answers erp customization requirements from the generated `analyzed/` data plane through the deterministic helper `tools/customization-qa.mjs`; it never calls an LLM and never writes the data plane.

- **Evidence surfaces**: `K` analyzed/erp-customization-registry/registry.json; `C` analyzed/erp-config/{config-keys,dictionaries,voucher-templates}.json; `S` analyzed/erp-assembly/{beans,xlib,tasks,actions,indexes}.json; `M` analyzed/erp-model/{indexes.json,consistency-report.json}; `O` analyzed/erp-orm/{indexes.json,check-reports/state-machine-proofs.json}; `F` analyzed/erp-orm/check-reports/state-machine-proofs.json; `X` analyzed/erp-model/consistency-report.json. Every declared path is reported `exists|missing`; a missing surface is honest failure, never fabricated evidence.
- **Report contract**: five sections (`1. 定制面归类`, `2. 定制点定位`, `3. 定制步骤`, `4. 影响面`, `5. 完备性证明引用`), each carrying at least one `Evidence (<codes>): <path>` line and one `Epistemic:` line. Labels are the closed set of `docs/design/knowledge-surface-epistemics.md` §2: `proved | measured | heuristic | judged`. Absence is written `measured (state: absent|unprovable, reason: ...)`; there is no fifth label.
- **Matching is heuristic**: `--requirement` tokenizes ASCII alphanumeric runs plus CJK bigrams and ranks candidates by distinct-token substring hits (N=5, minimum score 1 by default). It proposes surfaces; it does not decide the customization face.
- **Retrievability boundary**: `/search`'s kind whitelist does not register package chunks for these surfaces, so the skill reads the `analyzed/` JSON directly and makes no claim that `/search` can retrieve them. `index-data/kb.sqlite` graph counts are not delta evidence: an index older than the delta collector returns zero, which is stale, not "no delta".

## Configuration

`config.default.yaml` remains the global default and deep-merges with a user config. Library definitions, option bundles, and analysis profiles are versioned configuration fragments with `${ENV}` interpolation. Changing chunker identity, tokenizer, embedding model, or dimension invalidates the affected index projection rather than silently reusing incompatible data.

## Degradation and Failure Semantics

- Vector channel unavailable → FTS5-only; the response reports `degraded.vector`.
- Text channel unusable → vector-only; the response reports `degraded.text`.
- Decision model unavailable → deterministic rerank; the response reports the fallback.
- LLM provider unavailable → deterministic deep search; the response reports the engine that ran.
- Storage provider unavailable → the library reports `storage-unavailable`; other libraries remain searchable.
- Index missing or stale → `503 index-not-ready`; the service never answers from an unindexed library as if current.
- Silent algorithm switching and silent truncation are forbidden; every degradation is explicit.

## Baseline Suite and Quality Gates

`packages/kms-search/tests/baseline.test.ts` pins search quality against the real corpus. `node --test`, `pnpm run typecheck`, `pnpm run lint`, and `pnpm run check` are the quality gates. Scoped passes are labeled scoped; placeholders are not reported green.

## Migration Path

1. **Interfaces first** — introduce `StorageProvider`, `CorpusLayout`, query stage, and `AnalysisProvider` seams with the current implementations as defaults; no behavior change.
2. **Library registry** — add the registry and per-library options; keep the single `analyzed/` library as the default.
3. **Virtual filesystem** — add the DB-backed provider and blob store for registered directories and uploaded documents.
4. **Pluggable channels and analysis** — expose decision-model, graph, and additional rerank/analysis adapters behind option bundles.
5. **Console evolution** — library/profile selection, faceted filters, citation navigation, and explanation trace.

Every phase keeps the golden contract and baseline suite green and preserves the `analyzed/` source-of-truth rule.

## Analysis Denominator Registry

`tools/analysis-denominator.mjs` is the read-only mechanical denominator and disposition registry for the five analysis surfaces, emitting the closed `analysis-denominator-v1` envelope (`{schema, runId, sourceHead, denominator[], dispositions[], summary}`). It coexists with `check-report-v1` and `knowledge-report-v1` without modifying either schema. There are no timestamps: `runId` is `ad-` plus the first 16 hex digits of the SHA-256 of the canonical JSON over `{sourceHead, denominator, dispositions, summary}`; each key in `sourceHead` is a deterministic content hash of one read-only input directory (`erp-model`, `erp-orm`, `erp-config`, `erp-codegraph`, `erp-customization-registry`, plus `erp-checkout`). Entries are UTF-8 sorted and repeated runs over unchanged inputs are byte-identical.

The disposition vocabulary is the closed seven-value set `modeled | exempt-out-of-scope | exempt-legacy | exempt-technical | future | unknown | unmodeled`. `denominator[]` carries one row per surface/check with `denominatorSource`, `recompute`, `scopeDisposition`, `total`, and the seven disposition counts; `dispositions[]` carries one `{surface, checkId, id, disposition, reason, evidenceSurface}` row per denominator item. Every row asserts `total = sum(7 dispositions)`, and any closed-key violation, illegal disposition, missing input (exit 2), zero denominator without a whole-surface `scopeDisposition`, or empty checker output fails loud. `--out` rejects any path under `analyzed/`; recomputation of the MC checker passes `--no-default-report --report <tmp>` so `analyzed/erp-model/consistency-report.json` is never overwritten. `--strict` returns exit 1 when `unknown > 0`, `unmodeled > 0`, or a row has an empty denominator without `scopeDisposition`; the coverage gate consuming `--strict` belongs to the successor work item.

Denominator sources by surface:

- `check-model-consistency` (`MC-01..MC-09`): recomputed `check-model-consistency.mjs` findings plus `buildContexts` over `analyzed/erp-model` and `analyzed/erp-orm`, `analyzed/erp-config`, `erp:state-machines`, and the erp checkout. Item identities are displayed view fields (MC-01), xmeta props (MC-02), declared action args (MC-03), dict references (MC-04), editable view field triggers and prototype layout claims (MC-05), FSM model files (MC-06), module nodes and dependency edges (MC-07), BOM headers and lines (MC-08), and voucher template heads (MC-09). MC-01 hit filtering normalizes the two form-surface spellings (checker bare `form` backlink vs denominator `form:${formId}`; grid surfaces stay exact) before hit matching. MC-02 declares `java.sql.Timestamp` in `TYPE_MAPPING` and recovers a missing ORM `stdDataType` from the always-present `stdSqlType` through the declared fallback table; both keys absent stays `unknown`. MC-06 falls back to the checkout's platform dictionary dump (`app-erp-all/_dump/nop-app/dict`) when a stateProp dict is not in the erp config package; neither source has the dict stays `fsm-dict-missing`. Exempt platform surfaces (`ServiceContext`, to-one/internal/dotted relation props), all-custom archive grids, and adjudicated-empty permission attributes are `exempt-out-of-scope` / `exempt-technical`; unmapped types, unresolvable FSM entity/stateProp/dict, and orphan BOM lines are `unknown`, never `modeled`; a declared-empty legacy voucher template head (present row, `IS_ACTIVE=false`, zero lines) is `exempt-legacy`.
- `check-arch-patterns` (`PROC-01/02/03`): `analyzed/erp-codegraph` `@BizMutation` class implementations and interface declarations are separate denominator items; interface declarations are `exempt-out-of-scope`, class implementations with zero main call out-edges are `unknown` (`NOT-APPLICABLE(calls-empty)`, no conclusion about absence cause), and `PROC-02`/`PROC-03` enumerate depth-1 callee hops with rule hits `modeled` and other hops `exempt-technical`.
- `check-config-keys`: every key in `analyzed/erp-config/config-keys.json`. Keys with recorded consumers are `modeled`; every zero-consumer key requires a record in the adjudication ledger `docs/analysis/2026-12-27-wi11-config-key-adjudication.json` with the closed-key shape `{key, disposition, evidence, action}` and a seven-value disposition; a zero-consumer key without a ledger record stays `unknown` (a missing or invalid ledger fails loud or stays `unknown`, never a silent pass).
- `customization-registry`: every `analyzed/erp-customization-registry/registry.json` entry aligned by `registryId` to `registry-report.json`; `measured` facts and explicit-source entries whose fields are measured from the source section (upgrade-impact grade keyword-inferred per the declared registry rule) are `modeled`; an entry with no corresponding fact/signal stays `unknown`.
- `code-impact`: every `JAVA` `METHOD` entry in `analyzed/erp-codegraph/symbols.ndjson` under `src/main/java`, adjudicated by the three-way call closure over `usages.ndjson` `CALL` rows (see §Unknown Closure). An export carrying zero `CALL` rows is a data-loss signal: every item stays `unknown` (`inputs-absent`), never a mass-modeled pass.

Zero denominators, all-`NOT-APPLICABLE` slices, `candidate:*` verdicts, and zero findings never count as `modeled` or pass. Recompute: `node tools/analysis-denominator.mjs --out <file>` (optional `--root`, `--erp`, `--strict`, `--json`); tests: `node --test tools/tests/analysis-denominator.test.mjs`.

## Unknown Closure (erp-analysis-convergence WI11)

The coverage denominator closes honestly to `unknown=0` by real modeling, not by relabeling. The contracts below are locked by the dual-agent consensus (`docs/discussions/2026-12-27-2215-dual-agent-consensus-unknown-closure.md`, consensus-c1 `CONCUR-WITH-RESERVATION` with all reservation constraints merged) and are recorded verbatim:

- **code-impact three-way closure**: `analyzed/erp-codegraph/usages.ndjson` (194,498 `CALL` rows, `symbolId` non-null on every row) is the sole call-expression fact source, replacing the caller-only heuristic over `calls.ndjson`. Per main-scope method: (i) no call expressions in the export and no resolved callee edges → leaf, impact terminates → `modeled`; (ii) resolved call targets include main-scope methods → `modeled`; (iii) resolved call targets lie only outside main scope → `modeled` with evidence. Both the denominator (`tools/analysis-denominator.mjs`) and the impact engine (`tools/code-impact.mjs`) compute this closure from real call facts; a label swap without computation is prohibited. The impact engine reports `callExpressions.usagesCallRows` / `leafNoCallExpressions` and emits a `call-expression-presence` fact whose reason is artifact-reference phrasing.
- **C1 reservation — extractor semantics and reason phrasing**: confirmed by direct inspection of the export: `usages.ndjson` `CALL` rows are expression-level and caller-keyed (`symbolId == enclosingSymbolId` on every row; no callee identity, no resolved/unresolved marker), so unresolved call expressions DO enter the export as rows; target resolution lives only in `calls.ndjson`. Because a zero-row method is a statement about the artifact, not about the program, reasons use artifact-reference phrasing — `"no call expressions in nop-code usages export"` — and the stronger claim `"calls nothing"` is prohibited. An export with zero `CALL` rows is data loss: every code-impact item stays `unknown` and the gate stays red; two artifacts with no data never produce `modeled`.
- **N=50 sample audit**: the WI11 sample audit (`tools/wi11-sample-audit.mjs`, persisted artifact `docs/analysis/2026-12-27-wi11-code-impact-sample-audit.json`) draws a stratified N=50 sample over the live denominator that covers all three closure branches (leaf / main-scope callee / external-only callee) and re-derives each sampled disposition from the raw artifacts.
- **MC-01 hit normalization**: the checker emits bare backlink surface `form` while the denominator enumerates `form:${formId}` (plus `form:add` / `form:edit`); hit filtering normalizes both spellings to the shared key `form`. This is reconciliation of two surface spellings, not an exemption: a hit still requires entity+field match. A view field with no finding after normalization is a real defect → upstream fix or stays `unknown`; positive (real bare-form finding hits) and negative (no finding never flips `modeled`) tests are mandatory.
- **MC-02 type mapping**: `TYPE_MAPPING` declares `java.sql.Timestamp`; the declared `stdSqlType → stdDataType` fallback table (`STD_SQL_TYPE_FALLBACK`: VARCHAR/INTEGER/BIGINT/DECIMAL/BOOLEAN/DATE/TIMESTAMP) recovers comparability when the derived `stdDataType` column is absent. Both keys absent is the only `unknown` path; real `missing-field` findings are never swallowed (explicit assertion tests).
- **config-keys 56**: every zero-consumer key carries a closed-key record `{key, disposition, evidence, action}` in `docs/analysis/2026-12-27-wi11-config-key-adjudication.json`. Dead-key exemption label adjudication: **`exempt-out-of-scope`** — the 46 dead keys are declared platform/runtime configuration constants (declaration sites under `*/service/*Configs.java`/`*Constants.java`) whose consumers, when they exist, live in the nop platform runtime outside this repo's analyzed Java call surface; they are out of the analysis scope, not legacy seed remnants, so `exempt-legacy` would misstate them. Inline-read (9) and non-java-consumer (1) keys register their reading points as consumers → `modeled`. True dead keys are preferably deleted upstream.
- **MC-06 / MC-09**: the `sal-approval` `approveStatus` value domain is comparable through the platform dictionary fallback (`wf/approve-status` read from the erp checkout's merged-platform dictionary dump directory `app-erp-all/_dump/nop-app/dict/` under the erp root, via `loadPlatformDicts`), so no upstream write is required; a dict absent from both sources stays `fsm-dict-missing`. Voucher `template:2` is a declared-empty legacy seed row (`IS_ACTIVE=false`, deactivated, zero template lines) → `exempt-legacy` with seed evidence.
- **customization-registry 14**: each inferred-signal entry is checked against its explicit source section; fields are measured from the source, only the upgrade-impact grade is keyword-inferred per the declared registry rule (`basis=inferred`) → `modeled`; KMS-owned unverifiable inputs are fixed at the source (delete or add source); erp-side fact changes go through the upstream path. No `unknown` remains.
- **Gate discipline**: `tools/check-coverage.mjs` gate logic, the seven-value closed disposition set, and the conservation assertions take zero changes; the WI1/WI2 accepted plan files stay untouched; `analyzed/` regenerates only through existing pipelines. The WI10 tick precondition is `strictGate=pass` AND `convergence.mjs --consistency … --benchmark tools/data/analysis-capability-benchmark.json` reporting `deepQuestionsFailed=0` (`null` = never run, never a pass).

## Coverage Gate And Attribution Registry

`tools/check-coverage.mjs` emits the closed `coverage-check-v1` envelope (`{schema, runId, mode, strictGate, denominatorRunId, denominatorSummary, violations, gateStatus, assertion, exitCode}` plus optional `convergence`/`attribution` channels). It consumes `analysis-denominator-v1` via `--denominator <file>` or recomputes it read-only from `--root`/`--erp`. No clock timestamps exist; `runId` is `cc-` plus the first 16 hex digits of the SHA-256 of the canonical JSON over all other report fields. `--out` rejects any path under `analyzed/`.

The strict gate (default mode, `node tools/check-coverage.mjs`) exits 1 whenever `unknown > 0`, `unmodeled > 0`, `violated > 0`, or a denominator row has `total = 0` without a whole-surface `scopeDisposition`. `npm run check:coverage` binds `--gate-status`: it records the real `violations[]`, `strictGate: fail`, `gateStatus: violations-recorded` and exits 0 only as a truthful status-recording command; it never claims coverage is green. `--verify-convergence` recomputes `check-model-consistency.mjs` with `--no-default-report --report <tmp>`, validates `tools/data/convergence-attribution.json` against every live `error`/`warn` finding, runs `tools/convergence.mjs --attributed`, and exits 0 iff `unexplained = 0` and convergence exit 0 while still recording the strict gate's violations. No mode launders an `unknown` or `unmodeled` disposition into `modeled`.

`tools/data/convergence-attribution.json` is the deterministic `convergence-attribution-v1` registry (`{schema, runId, attributionHash, counts, keys[], findings[]}`). Every `error`/`warn` finding from the live checker is paired by `(check, code, instance)` with evidence paths and line numbers, an epistemic category from the closed set `proved | measured | heuristic | judged` (`docs/design/knowledge-surface-epistemics.md` §2), an attribution category from the closed set `tool-false-positive | strategy | declared-policy | erp-defect-awaiting-fix`, and a rationale. Attribution makes `unexplained` countable without deleting real problems: entries categorized `erp-defect-awaiting-fix` remain genuine upstream defects and must never be reported as zero unexplained problems or used to tick a convergence work item whose acceptance requires zero problems.

`tools/check-roadmap-consistency.mjs` mechanically compares roadmap checkboxes against a fresh live run of `coverage-check-v1`, `check-model-consistency.mjs`, and `convergence.mjs --attributed`. A checked convergence claim (`WI10` or an explicit zero-unexplained-problems claim) is stale (exit 1) while `unexplained > 0`, `problems > 0`, `strictGate = fail`, or `erpDefectsAwaitingFix > 0`; an unchecked claim is stale when all four are clean. `.github/workflows/proof-checks.yml` runs the same `coverage-tests`, `coverage-gate`, `convergence-attribution`, and `roadmap-consistency` commands as local verification without weakening `check:proofs` or `check:docs`.

## References

Deep research on reference knowledge-base projects and their mapping to this design lives in `docs/references/README.md`.

## Field-Level Impact And Write Semantics

- `field-impact-v1` 报告顶层封闭键 `{schema, runId, field, candidates, writeContract, summary}`；`runId = fi- + sha256(canonicalJson(input))[0:16]`，其中 `input` 的规范化 JSON 为 `{field, includeHeuristic, contract}`（`contract` 缺省为 `null`，不含图文件路径或时钟戳），canonicalJson 为 UTF-8 字节序键排序 JSON，无时间戳；`field` 为输入 `orm-field:<Entity>.<prop>` 节点 id。
- `candidates[]` 每项封闭键 `{targetId, targetKind, hops, direction, via, provenance, epistemic}`：`targetKind` 取统一工件图原生 16 类子集 `view-col|dict|java-method|state-transition|test`（roadmap 词表映射：`rule` → `state-transition`/`xbiz-action` 原生声明边，`testcase` → 原生 `test:` 节点，零虚构节点类型），`direction ∈ in|out`（按统一工件图边的存储方向对遍历方向逐边标注），`via` 为路径边 kind 数组，`epistemic` 直接继承 `artifact_edges.epistemic ∈ measured|heuristic`（禁止无依据升格为 `proved`/`judged`）；`name-match` 边恒 `heuristic` 且可通过 `includeHeuristic=false` 过滤；不存在命中不是 `absent/unused`，而是 `NONE`（合法空集，附分母与通道证据）。
- `writeContract` 封闭键 `{mode, writeCandidates, readOnlyTargets, reason}`：`mode ∈ exact-contract|none`；`writeCandidates` 为 `{targetId, operation, action∈create|update, actors}` 数组；`readOnlyTargets` 为 `{targetId, targetKind, write:false}` 数组（页面字段 `view-col` 与 `dict` 恒只读）；`reason ∈ exact-contract-matched|no-exact-operation-contract`。契约输入 `{schema, operation, targetField, match:'exact', domain, actors}`（封闭键），仅精确命中输出 `create|update` 写候选，禁止从 `java-method` 启发式推断写语义。
- `summary` 封闭键 `{denominatorNodes, denominatorEdges, reachableNodes, candidateCount, heuristicCount, writeCandidateCount, none, channelEvidence}`；`channelEvidence` 为 `{surface, pattern, scope, hitCount, sweepEvidence}` 结构，支撑 `NONE` 合法空集，禁止 `no-hit → absent/unused` 转述。
- CLI `node tools/field-impact.mjs --graph <artifact-graph.sqlite> --field <orm-field id> [--contract <contract.json>] [--include-heuristic] [--strict] [--out <path>]`：usage/缺图/缺字段/封闭键错/`--out` 写 `analyzed/` exit 2；`--strict` 且图不存在或输入字段不在图中 exit 1；正常分析 exit 0。
- 服务投影（本 WI 同步落地）：canonical `/r/NopKmsSearchApi__fieldImpact`（additive 操作目录与 `openapi-canonical.ts`）、MCP 第 17 个只读工具 `field_impact`（前 16 位次零变动）、React 控制台新增字段视图组件（在既有 `deep-trace`/`distribution`/`traceability`/`baseline-panel` 之外 additive，不改既有视图行为）。三冻结夹具字节不变。

## Derived Family And Shadow Entity Model

- `derived-family-model-v1`（JSON）顶层封闭键 `{schema, runId, sourceHeads, nodes, edges, sets}`；`runId = df- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`sourceHeads` 为 `derived-family-report.json` / `shadow-entities-report.json` / `layout-override-report.json` / `artifact-graph.sqlite` 的内容哈希；`nodes` 为 `{id, kind, generation, derivable, provenance}` 数组（`kind ∈ codegen|hand-override|shadow|vfs-delta`，`generation ∈ once|every-regen|not-generated`）；`edges` 为 `{from, to, kind, provenance, epistemic}`（`kind ∈ derives-from|overrides|shadows|delta-overrides`，`epistemic ∈ measured|heuristic`）；`sets` 封闭键 `{P, D, F, V}`，每集合为 `{id, reason, evidence}` 数组，`P`=必须手改集、`D`=重新生成集、`F`=依赖影响集、`V`=验证义务集。
- 标准变更输入 `derived-change-input-v1`：顶层封闭键 `{schema, familyModelPath, change}`；`change` 封闭键 `{kind, entity, field?}`，`kind` 封闭集 `add-column|add-state-transition|add-action|override-delta-bean|add-config-key`；对 `add-column` 等标准变更输出 P/D/F/V 四集合，逐项附证据面与 epistemic；`D` 必须区分 `every-regen` 与 `once`（一次性生成标 `generation: once` 且不误列为每次重生成）。
- CLI `node tools/derived-family.mjs --model <derived-family-report.json> --shadows <shadow-entities-report.json> --layouts <layout-override-report.json> --change <change.json> [--graph <artifact-graph.sqlite>] [--strict] [--out <path>]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`--strict` 且 `P` 或 `D` 为空（零分母）exit 1；正常 exit 0。
- `tools/data/{derived-family,shadow-entities,layout-override}-report.json` 与 `tools/model-surface-report.mjs` 为只读输入，保持零字节改动；`analyzed/` 与 sibling ERP 仓只读消费，不写入、不重建。

## Unified Change Plan Projection

- `unified-change-plan-v1`（JSON）顶层封闭键 `{schema, runId, pattern, change, sets, evidence, epistemic, unverified}`；`runId = ucp- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`pattern` 为五类 `change-pattern-v1` id 之一；`change` 为定位参数 `{entity, action?, key?, field?}`。
- `sets` 封闭键 `{P, D, F, V}`，每集合为 `{id, kind, source, evidenceRef, epistemic, reason}` 数组：`source ∈ pattern|derived-family|artifact-graph|string-bindings|code-impact|converter`，`epistemic ∈ measured|heuristic|judged`（禁止 `proved` 冒充静态预测）；`P` 必须手改集、`D` 重新生成集（区分 `every-regen`/`once`）、`F` 依赖影响集、`V` 必跑验证义务集（映射 `MC-*`/`_cases`/state-machine proof/`check:proofs` 真实命令）。
- `evidence` 为 `{surface, path, lines?}` 数组；`unverified` 为 `{id, reason, evidenceRef}` 数组（如 heuristic 模式未升级 `measured`、残差 553 中未命中项），禁止把未校准预测写成 `measured`。
- CLI `node tools/unified-change-plan.mjs --pattern <id> --entity <Entity> [--action <name>] [--key <key>] [--field <field>] [--derived <derived-family-report.json>] [--out <path>] [--strict] [--out-protected-check]`：usage/未知 pattern/缺 entity/封闭键错/写 `analyzed/` exit 2；`--strict` 且任四集合为空或 `V` 无验证命令 exit 1；正常 exit 0；三冻结夹具与既有模式/报告字节不变。

## Resource-Deps Graph Completion

`tools/resource-graph-completion.mjs` performs a read-only completion check over the `erp-change-impact` WI7/WI13 cross-roadmap data plane: it verifies `analyzed/erp-codegraph/resourceDependencies.ndjson` and queries `packages/kms-search/index-data/knowledge-objects.sqlite` without writing `analyzed/`, duplicating the 29,673 resource dependency rows into the object store, or forging resolved links/anchors. The zero-link condition of the object graph is eliminated by the WI13 cast; resource dependency edges are projected only as typed evidence-chain counts, and unresolved `nop-code:` / `DELTA_OVERRIDE` residual gaps stay visible.

  - `resource-graph-completion-v1` 报告顶层封闭键 `{schema, runId, resourceDeps, objectGraph, anchors, gaps, summary}`；`runId = rgc- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`resourceDeps` 为 `{path, lineCount, byEdgeType, sourceHead}`；`objectGraph` 为 `{objects, links, resolvedLinks, unresolvedRefs, linkTypes}`（来自只读 `knowledge-objects.sqlite`）；`anchors` 为 `{total, matched, degraded, stale, unresolved}`；`gaps` 为 `{degradedAnchor, unresolvedLink, unimplemented, untested, sample[]}`（`sample[]` 逐条带 `{kind, ref, reason, evidence}`）。
  - `summary` 封闭键 `{zeroLinksResolved, resourceDepsProjected, degradedAnchorRemediated, residualGaps, honestBoundary}`：`zeroLinksResolved: true` 当且仅当 `objectGraph.links > 0 && objectGraph.unresolvedRefs === 0`；`degradedAnchorRemediated` 不得由未解析的 `nop-code:`/`DELTA_OVERRIDE` 冒充为 0，须附残差理由；`residualGaps` 列出按当前解析面仍不能静态判定的 gap 数与原因（禁止把 `degraded-anchor` 洗成 0）。
  - CLI `node tools/resource-graph-completion.mjs [--deps <resourceDependencies.ndjson>] [--db <knowledge-objects.sqlite>] [--out <path>] [--strict] [--out-protected-check]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`--strict` 且 `objectGraph.links === 0` 或 `resourceDeps.lineCount === 0` 或 `anchors.total === 0` exit 1；正常 exit 0。

## Full Capability Projection

  - **单一操作目录**：`packages/kms-search/src/api-catalog.ts` 新增 `capability-catalog-mcp-v1` 常量（导出只读能力投影表），每行封闭键 `{id, rpc, mcpTool, cli, scope, responseSchema, direction, epistemic, args}`；目录为 canonical `/r/{BizObj}__{method}`、MCP 只读工具与 React 视图的唯一事实面，CLI 为实际确定性计算后端（服务面通过受控 `spawnSync` 调用，无写 `analyzed/`、无网络、无 LLM、超时 30s）。
  - **投影集合（additive 12 项，固定顺序）**：`capability_denominator`、`capability_coverage`、`semantic_validate`、`semantic_prove`、`semantic_analyze_change`、`field_certificate`、`field_channel_negation`、`runtime_differential`、`quantity_obligations`、`derived_family`、`unified_change_plan`、`draft_validate`。每项 `rpc` 为 `NopKmsAnalysisApi__<PascalName>`，`mcpTool` 与 `id` 同名，`direction ∈ in|out|both`，`epistemic` 取自 `proved|measured|heuristic|judged` 的描述性分类（逐边呈现不伪装），`args` 仅接受已登记封闭参数键。
  - **报告契约**：每项服务/MCP 响应为 `{schema, runId, data}` 固定三键（`schema` 为对应 CLI 报告 schema 名，`runId` 与 CLI 输出逐字一致，不改类别、不改封闭报告键）；调用失败返回既有 `RpcError` 错误码，超时/越界输入不伪造空成功。
  - **React 投影**：在 `deep-trace`/`distribution`/`traceability`/`baseline-panel` 之外新增单一 `capability-panel.jsx`（在 `main.jsx` 以 additive view `capabilities` 挂载），从 `/v1/capabilities` 与本操作目录渲染 12 项能力命令、方向/认识论与最近一次只读回放摘要；既有视图行为零改动。
  - CLI `node tools/capability-projection.mjs --list | --check --catalog <api-catalog.ts> [--out <path>]`：`--list` 输出 12 项目录摘要；`--check` 校验目录键/顺序/工具位次/三冻结夹具字节/三冻结 sha256；usage/封闭键错/越界 `--out` exit 2；校验失败 exit 1；正常 exit 0。

## Quantity Conservation Obligation Production Wiring

`tools/mc09-obligation-derive.mjs` derives quantity-conservation obligations from the real voucher-template seed read as committed content at the pinned erp commit (default `c889aab2f`, `--erp-commit`), never from the live tree alone; the erp checkout is read-only. The derive output is the closed `obligation-input-v1` (`{schema, obligations}`) written to `tools/data/mc09/mc09-obligation-input.json` plus the evidence sidecar `tools/data/mc09/mc09-derive-evidence.json` (`mc09-obligation-derive-v1`: per-template and per-line seed evidence `file:line`, direction-dict options, pinned/live file SHA-256, per-template pin↔live drift flags, skip candidates for deactivated templates with `IS_ACTIVE=false` seed evidence, and the observed erp `sourceHead`). `--out` rejects any path under `analyzed/`; usage and missing-pin errors exit 2. There are no timestamps: `runId` is `m09d-` plus the first 16 hex digits of the SHA-256 of the canonical (sorted-key) JSON over the derive payload, so repeated runs over unchanged inputs are byte-identical.

Per active template the derive emits one `quantity-conservation` obligation: `initial` carries the state plus one zero balance per seed `ACCOUNT_KEY`; `invariant.multipliers` carry one non-negative multiplier per amount key (the judgment engine rejects negative multipliers as `zero-multiplier`, so the debit +1 / credit −1 direction signs are carried by the per-amount-key net transitions `net:<template>:<amountKey>` whose deltas aggregate debit lines as +1 and credit lines as −1, each direction validated against `erp-fin/dc-direction`); `claim` names `net-conservation`. A deactivated template yields an obligation with an empty transition set (a skip candidate). Direction options, empty `AMOUNT_KEY`/`SUBJECT_CODE` lines, and dict-known non-DEBIT/CREDIT sides follow the same closed line-validity rules as the MC-09 static check and are excluded from the net with the exclusion recorded in the evidence sidecar.

`tools/check-model-consistency.mjs` integrates the verdict region additively when `--erp-commit` is passed and MC-09 ran: after the unchanged static findings, it imports `judge()` from `tools/quantity-obligations.mjs` directly (same process, closed contract unchanged), and attaches the closed `mc09-verdict-region-v1` region to the report under `mc09VerdictRegion` with exactly the keys `{schema, sourceHead, erpCommit, obligations, verdicts, summary, reconciliation}`. Verdict rows are the `obligation-verdict-v1` rows copied verbatim (id, kind, verdict, reason, approx, polarity, certificate?, witness?); `verdicts[].verdict` is the closed four-value set `proved | violated | unprovable | skipped`. The reachable reason subset is: `skipped` → `missing-model` / `empty-domain` (from the judgment engine's closed REASONS) or `pinned-source-drift` (WI24 reconciliation-level naming, never produced silently); `unprovable` → `bound-exceeded` / `non-inductive-invariant` / `zero-multiplier` / `unsupported-claim`. Discipline is mechanical: `violated` always carries a replayable `witness` and `proved` quantity-conservation rows always carry a multiplier induction `certificate`; `unprovable`/`skipped` never carry a certificate. When the pinned seed content hash differs from the live tree for a template, that template's verdict is recorded `skipped(pinned-source-drift)`, counted in `summary.skippedPinnedSourceDrift`, and named explicitly in `reconciliation.driftTemplates`; the pin is never silently re-pinned. A stale derive ledger (recorded live hash differing from the recomputed live hash) is a tooling error, never a silent pass.

The reconciliation block pairs every template one-to-one with its static MC-09 state under the closed mapping `balanced → proved`, `unproven → unprovable | violated`, `vacuous → skipped`, `invalid → skipped` (a `pinned-source-drift` skip is legal for any static state but must appear in `driftTemplates`). Any other pairing is a conflict: the checker reports it and exits 1 (fail-loud), never rewrites a static finding. The verdict region is an additional judgment surface, not a replacement: it never enters the findings denominator, the MC-09 static codes and `severityPolicy` are unchanged, and every static finding is still emitted per the MC registry policy (no double counting). The derivation never modifies the MC-01..MC-08 checks, the live-tree read path of `loadVoucherTemplates`, or `tools/quantity-obligations.mjs`; `tools/check-coverage.mjs` gate logic, the seven-value disposition set, and its conservation assertions take zero changes.

## Architecture Attribution Gate

`tools/arch-attribution.mjs` consumes the `check-report-v1` arch report emitted by `npm run check:arch` into its scratch output path, plus the read-only `analyzed/erp-codegraph` data plane, and attributes every `PROC-*` FAIL into the deterministic ledger `docs/analysis/2026-12-28-wi24-arch-attribution.json` with the closed schema `arch-attribution-v1` (`{schema, runId, erpCommit, sourceHead, total, attributed, unexplained, byCategory, entries}`). Each entry carries exactly the keys `{check, subject, category, evidence, ownerPointer, epistemic}`; `category` is the closed set `declared-exemption | exemption-registry-candidate | erp-defect-awaiting-fix | tool-scope-boundary`, so every FAIL lands in exactly one category; `evidence` lists the subject and every hit callee symbol with its measured `file:line` from the code graph (`epistemic: measured`, never upgraded); `runId` is `aa-` plus the first 16 hex digits of the SHA-256 of the canonical JSON over the ledger payload, with no timestamps, so repeated runs are byte-identical. The erp exemption registry is read as committed content at the pinned erp commit (`--erp-commit`, default `c889aab2f`); the erp checkout is never written.

PROC-01 hits are classified mechanically per the registry's own adjudication rules over the delegation-chain evidence (the hit callee symbol list): a subject declared in the pinned registry → `declared-exemption` (owner pointer `erp:docs/architecture/processor-per-mutation-exemption-registry.md@<pin>`); an unregistered subject whose callees include an engine-component suffix (`*Engine`/`*Dispatcher`/`*Calculator`/`*Poster`/`*Generator`/`*Registry`/`*Provider`/`*Settler`/`*Gateway`) or a cross-domain Biz call → `erp-defect-awaiting-fix` (owner pointer `docs/roadmaps/erp-analysis-convergence-roadmap.md#wi10`); any other unregistered subject whose evidence matches the registry's single-entity state-flip shape → `exemption-registry-candidate` (pointer only, registry adjudication stays human/ask-first, zero erp writes). PROC-03 hits are expanded per symbol: each `caller → engine-component` reference becomes its own entry, classified by the same rules. `tool-scope-boundary` (owner pointer `docs/architecture/knowledge-query.md#analysis-denominator-registry`) is reserved for hits caused by the checker's denominator scope rather than the code.

The gate is the independent command `node tools/arch-attribution.mjs --gate`, which prints `{total, attributed, unexplained, byCategory}` and exits 0 iff `unexplained = 0` — every FAIL covered by exactly one attributed entry with measured evidence (subject and every hit callee symbol resolved to `file:line` in the code graph) and an owner pointer; a FAIL whose symbols are absent from the code graph stays `unexplained` and the gate exits 1 instead of passing on null evidence. `erp-defect-awaiting-fix` entries count as attributed: attribution makes residual upstream defects countable without deleting them, never reports the code as fixed, and points each one at the convergence roadmap WI10 queue; `npm run check:arch` keeps its own honest exit code until the upstream fixes land. `--out` rejects any path under `analyzed/`; usage, missing pin, or missing data-plane errors exit 2.
