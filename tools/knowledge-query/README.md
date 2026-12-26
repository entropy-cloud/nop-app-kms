# knowledge-query — standalone retrieval service over `analyzed/`

Node.js ESM service that pre-indexes the [`analyzed/` layout](../../docs/architecture/ingest-pipeline.md)
(S5-completed documents only) into SQLite (FTS5 trigram + optional vectors) and serves
retrieval over REST and MCP. The `analyzed/` tree stays the single source of truth — the
index is a disposable artifact under `index-data/` (gitignored); delete it and re-run
`index.ts` at any time.

Owner doc: [`docs/architecture/knowledge-query.md`](../../docs/architecture/knowledge-query.md) (walk contract, degradation ladder, golden contract)

## Install

```bash
cd tools/knowledge-query
pnpm install          # runtime: js-yaml; dev: typescript + @types for `npm run typecheck`
```

Requires Node.js >= 25 (built-in `node:sqlite` + native TypeScript type-stripping —
sources are `.ts` and run directly via `node file.ts`; no build step).
Typecheck: `npm run typecheck` (`tsc --noEmit`). Tests: `npm test`.

## Build the index

```bash
# incremental refresh of the default corpus (repo-root ./analyzed) into ./index-data
node index.ts

# machine-readable summary
node index.ts --json

# full atomic rebuild (fresh db built in a temp file, rename-swapped in)
node index.ts --force

# a different corpus / index location
node index.ts --corpus /path/to/analyzed --config my-config.yaml
```

Sample output (393 S5-done docs, 2026-10-15):

```
index: done: docs walked=393 indexed=393 unchanged=0 failed=0;
  chunks {"inserted":16670,...,"poison":0}; complete=true in 13096ms
```

Incremental semantics: a doc whose `split/chapters` fingerprint is unchanged is skipped
entirely (`unchanged` log line); inside a changed doc, per-chunk content hashes decide —
unchanged chapters cost zero. Embeddings are cached per text hash (`embed_cache`), so a
re-run after an outage only pays for text that was never embedded. A run that ends with
failures exits non-zero (`indexComplete:false`) and is resumable: just run `index.ts`
again.

## Console

`http://127.0.0.1:<port>/` serves the console — a thin client over the REST surface
(no framework, no build step). The console is strictly read-only: it exposes no cache
refresh, rebuild, or any other mutation action. Index maintenance is a CLI concern
(`index.ts` / `scripts/kqs-ctl.mjs`); the `POST/DELETE /admin/reindex` endpoints exist
for that path, not for the page.

**Statistics** — Index health (documents / chunks / vectors / index size), vector
coverage with a meter, freshness (stale + orphan docs, last indexed), corpus distribution
by card organization / document class / chunk kind, and the service's own request and
latency counters.

**Rebuild index** — triggers the incremental index CLI in a child process and polls it, so
a drifted index can be caught up from the page instead of a shell. Explicit confirmation,
single-flight (a concurrent run is refused with 409), a bounded log tail, and cancel. On
success the service reloads its store _and its in-process vector map_ — without that reload
the newly indexed chunks stay invisible to the vector channel until a restart. `Full
rebuild (--force)` is the slower atomic-swap variant behind a second confirmation.

**Deep links** — `?q=...&deep=1&limit=20&org=acme` pre-fills the form and runs it, which
makes a result set shareable.

**Deepsearch trace** — when `deep` is requested the expansion chain is rendered as a
seven-step flow (seed query → seed set → seed sources → expansion terms → expansion
queries → expansion hits → fusion and repair) and the panel opens automatically.

## Console (React + Vite)

The console is a React 19 + Vite app in its own pnpm package, built into the directory the
Node service serves from.

```bash
pnpm --filter knowledge-query-web build   # -> tools/knowledge-query/public/_assets/
pnpm --filter knowledge-query-web watch   # not supported; use dev in web/
cd web && pnpm dev                        # Vite dev server, proxies /search &c to :8120
```

If the bundle has not been built, `GET /` returns **503** with the build command rather than
a blank page.

**Markdown reader** — chapter text opens in **Rendered** mode (GFM tables, headings, code
blocks), with a **Raw** toggle for the source text exactly as stored in `analyzed/` — what a
reviewer diffs and greps. The per-chapter YAML header (title / source pages / sha256) is
split out and shown as a metadata line instead of being rendered as prose. Rendering is
`marked`, so the raw HTML the corpus embeds on purpose (`<a id="pdf-page-N">` page anchors,
`<table>/<td>`, `<sup>/<sub>/<u>`) survives.

Both palettes (light default, dark behind the header toggle) keep every text token at
≥ 4.5:1 contrast on the surface it sits on — asserted by `tests/console.test.ts`, and light
is the default because the console exists to read long spec snippets.

## Configure

All behavior is driven by `config.default.yaml` (shipped) deep-merged with an optional
user config. The essentials:

```yaml
corpus: analyzed # analyzed/ layout root
index:
  root: index-data # package-relative default (index-data/ here)
  fts-tokenizer: trigram # trigram | unicode61
  max-chunk-chars: 6000
embedding:
  adapter: openai-compat # none | openai-compat | hash (tests only)
  endpoint: ${OMLX_URL:-http://127.0.0.1:8091}
  model: Qwen3-Embedding-0.6B
search:
  rrf-k: 60
  weights: { text: 0.5, vector: 0.5 }
  rerank: { adapter: none, class-boost: { D: 0.05, B: 0.02 } }
  mmr-lambda: 0.7
  deep:
    {
      enabled: false,
      seed-k: 8,
      seed-min-score: 0.35,
      expansion: titles,
      max-terms: 12,
      max-expansions: 3,
      neighbors: 1,
      weights: { seed: 0.35, expansion: 0.65 },
    }
server:
  port: 8120
  mcp: false
```

- The default embedding binding is the **repo-local oMLX stack** serving
  `Qwen3-Embedding-0.6B` (1024 dims, Apache-2.0) — see
  [`docs/architecture/embedding-model-decision.md`](../../docs/architecture/embedding-model-decision.md)
  for the selection rationale and the cross-lingual measurements. It exists because the
  corpus body is ~all English while queries may be Chinese: only a real multilingual
  embedding endpoint retrieves those (Appendix A #9/#10).
- `embedding.adapter: none` degrades the vector channel to unavailable and search runs
  pure FTS5; `hash` is deterministic pseudo-embeddings for tests only.
- The active model and its dimension are **pinned in the index** (`index_meta.embed_model`
  / `embed_dim`). Changing either invalidates the stored vectors rather than leaving them
  silently mismatched — see [Backfill](#backfill-vector-coverage).
- `${VAR}` / `${VAR:-fallback}` interpolation works in every string value.

## Backfill vector coverage

`index.ts` embeds what it indexes, but an index **built while the vector channel was off**
(`adapter: none`), or one whose embedding model was later swapped, has chunks with no
usable vectors. Both cases fail silently by default, so the coverage tool is explicit:

```bash
node backfill-embeddings.ts --check     # diagnose only; exit 1 when gaps exist
node backfill-embeddings.ts             # fill every pending chunk (idempotent, resumable)
node backfill-embeddings.ts --limit 500 # paced catch-up; re-run until it exits 0
node backfill-embeddings.ts --json      # machine-readable report
```

The report names how many documents have **no vector support at all**, which is the direct
answer to "which data still cannot be searched semantically". Exit codes: `0` complete,
`1` incomplete or endpoint unreachable, `2` configuration error.

## Deploying without a GPU: the vector pack

Everything in the index is derived from `analyzed/` and rebuilds in ~30s. **Embeddings are the
one input that cannot be recomputed** on a machine without a model, so they travel as a single
file (`vecpack.ts`).

```bash
# authoring machine (has the model): export the corpus vectors once
node vecpack.ts export --out vectors.kqvpack --quant int8     # 17308 vectors -> 20.9 MB

# deployment machine (no model): build the index from the corpus, then import
node index.ts --config deploy.yaml            # deploy.yaml sets index.root + embedding.adapter: none
node vecpack.ts verify --pack vectors.kqvpack # dry run: what would apply / what is missing
node vecpack.ts import --pack vectors.kqvpack # fills vectors by embed-input key
node server.ts serve
```

**Reuse rules — enforced, never guessed.** A block applies only when the pack and the local
index agree on model + dimension **and** the chunk's embed-input key (sha256 of
title + breadcrumb + summary + text[:6000]) is identical. An edited chapter, a changed chunker
or a different model ⇒ the block is skipped, the chunk stays `pending`, and `/stats` shows the
coverage gap instead of the vector channel answering with the wrong neighbour.

**int8 costs nothing measurable.** 20.9 MB instead of 70.9 MB (float32). Measured against the
Appendix A truth queries — 10 queries, float32 vs int8-restored: **same top-1 document 10/10**,
mean top-10 overlap 9.5/10. Use `--quant float32` when you want the payload verbatim.

**Startup probe (why a model-less machine is not slow).** With `adapter: openai-compat` and no
endpoint, every query used to burn `MAX_RETRIES` + backoff (~1.5 s) before falling back to
FTS5 — per request, forever. The service now probes the endpoint **once at startup** and, if it
is unusable, turns the vector channel off for the whole process: the log says why, `/health`
and `/stats` report it under `embedding`, and queries go straight to FTS5 (`vectorMs: 0`).
The stored vectors are left untouched — restart once the endpoint is back.

```bash
curl -s localhost:8120/health | jq .embedding
# { "adapter": "openai-compat", "active": false, "degraded": true,
#   "reason": "no vector returned — embeddings endpoint 404: <!doctype html>", "probed_ms": 1030 }
```

Knobs: `embedding.probe: false` skips the probe, `probe-timeout-ms` (default 30000, generous
because a cold model is slow to answer its first call), `degrade-on-probe-failure: false` keeps
the channel configured and degrades per query instead. The **indexer never auto-degrades**: a
text-only index is a deliberate choice, so `index.ts` reports the run incomplete (exit 1, chunks
pending for `backfill-embeddings.ts`) unless you pass `--allow-no-embeddings`.

**What the pack does NOT remove: the query still needs a model.** Search embeds the incoming
query at request time, so a server with no embedding endpoint can only run the FTS5 channel —
that is the documented degradation contract (`embedding.adapter: none`), not a pack defect.
What the pack removes is the corpus-side cost: embedding 17k chunks measured 2.9–6.3 chunk/s on
CPU (roughly 50–100 minutes), versus zero for an imported pack. A modest CPU-only model
(Qwen3-Embedding-0.6B, 1.1 GB) is enough to serve queries.

## Start / stop (LAN service)

`scripts/kqs-ctl.mjs` starts and stops the service with **no flags** — bind, port and token
are built in:

```bash
pnpm kqs start      # bind 0.0.0.0, port 8120, auth-token nop123; detached, ready-gated
pnpm kqs status     # exit 0 ready | 1 running but not ready (or unmanaged) | 3 not running
pnpm kqs logs       # last 80 lines of _tmp/kqs/serve.log
pnpm kqs stop       # SIGTERM, drain up to 15s (runbook §4), then SIGKILL
pnpm kqs restart
```

- **Ready = `/health` `ok && index.present`** (runbook §3). A missing `index-data/kb.sqlite`
  is refused before the service is spawned; a start that never becomes ready prints the log
  tail. `start` is idempotent and refuses a port held by something else.
- **Everything lives in the script**: `bind 0.0.0.0`, `port 8120`, `auth-token nop123`, config
  = `config.default.yaml` + that LAN profile written to `_tmp/kqs/config.yaml`, state/pid in
  `_tmp/kqs/state.json`. `KQS_CTL_{BIND,PORT,TOKEN,ROOT,CONFIG,STATE,WAIT_MS}` are test/ops
  overrides, not a command-line interface.
- **LAN access** (WI-O2 refuses a non-loopback bind without a token, so one is always set):
  - console: `http://<lan-ip>:8120/?token=nop123` — the page remembers the token for the tab
    session, re-forwards it as an `Authorization` header on every call and strips it from the
    address bar;
  - API: `Authorization: Bearer nop123` or the same `?token=nop123` query parameter
    (the header wins when both are present; `/health` and `/assets/*` are always open).
    A URL carrying the token is a credential — it lands in browser history and in anyone you
    share the link with. The service's request log records `url.pathname` only, so tokens never
    reach it.
- `stop` only kills this service: the pid in `_tmp/kqs/state.json`, or the pid listening on
  the port whose command line matches `server.ts serve` (`lsof`, falling back to `ss`) —
  a recycled pid that is not this service is refused rather than signalled.
- Supervised deployments still use launchd/systemd per `deploy/runbook.md` §5; this script is
  the local on-off switch.

## Serve (REST)

```bash
node server.ts serve --port 8120
```

### AI self-describing exploration surface

`GET /v1/capabilities` returns a capability document listing every endpoint (usage + an
executable example); `GET /openapi.json` is the OpenAPI 3.1 projection of the same registry.
Each data response also embeds a one-line `usage` breadcrumb, so an AI can navigate from
any response without prior docs:

```bash
curl 'http://127.0.0.1:8120/api'                                 # catalog + howto
curl 'http://127.0.0.1:8120/docs?org=acme&class=D&limit=20'      # list docs
curl 'http://127.0.0.1:8120/docs/acme/base-i/clearing/data-codes' # chapter map (titles+summaries+pages)
curl 'http://127.0.0.1:8120/chapter?doc=acme/base-i/clearing/data-codes&file=008-avs-response-code.md'
```

Flow: `/docs` → `/docs/{target}` (chapter map) → `/chapter` (full text), or
`/search?q=...` first, then feed `hit.doc` + `hit.chapter_file` into the latter two.
Search responses report `total` (fused candidates pre-MMR) and `returned` (top-k).

### Basic queries

```bash
curl 'http://127.0.0.1:8120/health'
curl 'http://127.0.0.1:8120/search?q=interchange%20fee%20table&org=globex&limit=3'
curl -X POST http://127.0.0.1:8120/search -H 'content-type: application/json' \
  -d '{"q":"response code 05 meaning","limit":5,"filter":{"field":"class","operator":"=","value":"D"},"debug":true}'
curl 'http://127.0.0.1:8120/stats'
```

Response shape per hit (full provenance):

```json
{
  "doc": "acme/base-i/clearing/data-codes",
  "class": "D",
  "chapter_file": "008-avs-response-code.md",
  "kind": "text",
  "title": "...",
  "pages": [8],
  "score": 0.6,
  "summary_snippet": "...",
  "text_snippet": "the sentence around the first matched term...",
  "source": { "doc": "...", "chapter_file": "...", "pages": [8], "text_hash": "a1b2c3d4" }
}
```

Routes:

| Route                                             | Meaning                                                                                                                                                                          |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /search`                                     | flat params: `q, limit, class, org, system, kind, doc, chapter, filter(JSON), debug, deep`                                                                                       |
| `POST /search`                                    | JSON body: `{q, limit, filter, channels:{text,vector}, deep, debug}`                                                                                                             |
| `GET /health`                                     | liveness; `index.present` + a sanitized effective-config summary                                                                                                                 |
| `GET /stats`                                      | freshness + aggregates: coverage (vectors/pending/pct), chunk counts by kind, corpus distribution by org/class/kind, service request + latency counters, index bytes, build meta |
| `POST /admin/reindex`                             | `{confirm:true, force?:bool}` → 202 with the job; 400 without confirm, 409 if one is already running, 501 if the server has no runner                                            |
| `GET /admin/reindex?tail=N`                       | job status + bounded log tail                                                                                                                                                    |
| `DELETE /admin/reindex`                           | cancel a running job                                                                                                                                                             |
| `GET /v1/capabilities`                            | capability document: every endpoint with usage + executable example (for AI agents)                                                                                              |
| `GET /openapi.json`                               | OpenAPI 3.1 projection of the operation registry (machine-readable discovery)                                                                                                    |
| `GET /docs?org=&system=&class=&q=&limit=&offset=` | list indexed documents (q = path substring; content search is `/search`)                                                                                                         |
| `GET /docs/{target}`                              | path form of the chapter map (same as `/doc-structure?doc=`)                                                                                                                     |
| `GET /chapter?doc=&file=`                         | read-only chapter text (sidecar title/summary/pages + `chars` length)                                                                                                            |
| `GET /doc-structure?doc=`                         | document navigation: chapter list (title/summary/pages/keywords/converted-image count) with per-chapter index coverage                                                           |
| `GET /baseline`                                   | the frozen Appendix A query table used by the console rerun                                                                                                                      |

## Deepsearch

`deep` turns on a second retrieval stage that is **deterministic — no LLM is involved**
(design principle 4 keeps judgment out of this service). It is a pseudo-relevance
feedback loop over the vector channel:

1. **seed** — the query is embedded once and run through the vector channel;
2. **seed set** — the top `seed-k` hits at or above `seed-min-score` become
   pseudo-relevant anchors;
3. **expand** — each seed contributes title / breadcrumb / keywords (plus leading body
   tokens when `expansion: snippets`) after stopword removal, and the strongest terms are
   packed into at most `max-expansions` follow-up queries;
4. **re-retrieve** — every follow-up query is embedded and scanned through the _same_
   pre-filter, so expansion can never widen the caller's filter scope;
5. **fuse** — `text` / `seed` / `expansion` join one weighted RRF (`search.deep.weights`);
6. **repair** — siblings of the surviving hits (same chapter, `ord ± neighbors`) enter the
   candidate pool, recovering answers that a chunk split cut in half.

`deep` accepts a boolean toggle or a partial override object; unknown keys and
out-of-range values are rejected like every other whitelist entry. When deepsearch is
requested the response carries a `deep` trace (`seeds`, `terms`, `queries`,
`expansionHits`, `neighbors`) that the console renders — **a request without `deep` is
byte-compatible with the original `/search` contract**.

```bash
curl -X POST http://127.0.0.1:8120/search -H 'content-type: application/json' \
  -d '{"q":"posted transaction reversal","limit":8,"deep":true,"debug":true}'

curl -X POST http://127.0.0.1:8120/search -H 'content-type: application/json' \
  -d '{"q":"同步窗口","limit":5,"deep":{"seed-k":6,"expansion":"snippets","neighbors":2}}'
```

Filter syntax (haystack three-key + AND/OR nesting):

```json
{ "field": "org", "operator": "=", "value": "acme" }
{ "operator": "AND", "conditions": [
    { "field": "class", "operator": "=", "value": "D" },
    { "field": "kind", "operator": "=", "value": "image-text" } ] }
```

Fields: `org` (first target segment), `system` (second), `doc` (exact target), `chapter`
(exact chapter file name), `class`, `kind` (`text` | `image-text`), `keywords`, `pages`.
Operators: `=`, `!=`, `in`, `not_in`.

## Serve (MCP, optional)

```bash
node server.ts mcp
```

stdio MCP server (newline-delimited JSON-RPC 2.0, no SDK): `initialize`, `tools/list`
(one tool, `search`), `tools/call` with `{q, limit, filter, debug}`. Wire it into any
MCP client/inspector as the command `node tools/knowledge-query/server.ts mcp`.
`server.mcp` in the config stays `false` — the stdio subcommand is the explicit opt-in.

## Tests

```bash
node --test tests/**/*.test.ts          # full suite (includes the Appendix A baseline)
node --test tests/baseline.test.ts   # baseline acceptance in one command (~20s:
                                      # rebuilds a real index from analyzed/ into a
                                      # temp dir, runs all 10 frozen queries)
```

## Relationship to the rest of the repo

- `tools/analyzed-pipeline/query.mjs` remains the zero-dependency lexical fallback; this
  service is its indexed, service-shaped upgrade. Neither modifies `analyzed/`.
- `tools/analyzed-pipeline` refreshes this index per document after S5 (`retrieval:` config
  block), so a freshly analyzed PDF is searchable without a manual sweep. The index stays
  owned by this package.
- No new `schemas/`; index artifacts never enter `extracted/`.
- Rollback: delete `index-data/`, stop the server — the repo is untouched.

## Tests

```bash
node --test tests/**/*.test.ts          # full suite (includes the Appendix A baseline)
node --test tests/baseline.test.ts   # baseline, offline: FTS5 channel only (~18s)
KQS_BASELINE_LIVE=1 node --test tests/baseline.test.ts
                                     # baseline, live: reuses index-data/kb.sqlite with the
                                     # embedding model, asserts the cross-lingual #9/#10
node --test tests/deep.test.ts       # deepsearch: expansion, seeds, neighbours, whitelist
node --test tests/backfill.test.ts   # coverage tool + model-switch repair
```

Tests use the `hash` adapter or an in-process stub endpoint, so the suite never needs a
live model. `KQS_BASELINE_LIVE` is the only mode that does — it skips with a clear message
when the endpoint is unreachable or the index is not built.

## Quality gates (static analysis)

Toolchain mirrored from the reference `nop-chaos-flux` setup: Prettier + strict type-aware
ESLint + ported checker scripts. One command runs them all:

```bash
pnpm run check     # typecheck · eslint --max-warnings=0 · prettier --check · src-artifacts
                   # · oversized · any-ratchet · knip · jscpd
pnpm test          # node --test 'tests/**/*.test.ts'
pnpm run lint:fix  # eslint --fix
pnpm run format    # prettier --write .
```

- `eslint.config.js` — `typescript-eslint` **strictTypeChecked** (type-aware) + unicorn
  `filename-case` + React 19 rules for `web/`. The `any` family is disabled on purpose and
  replaced by a ratchet: `scripts/baselines/any-baseline.json` counts may only go DOWN;
  `pnpm run check:any-baseline:update -- --reason "…"` re-registers consciously.
- `scripts/check-any-baseline.mjs`, `scripts/check-oversized-code-files.mjs` (WARN 500 /
  ERROR 700, explicit opt-in exemptions), `scripts/verify-no-src-artifacts.mjs` — ported from
  `nop-chaos-flux`.
- `knip.json` (unused files/exports/deps) and `.jscpd.json` (duplication, threshold 0).
- A `pre-commit` hook (`.husky/pre-commit` → `lint-staged`) lints/formats only the staged
  files; `core.hooksPath` points at `tools/knowledge-query/.husky`.

## Operational notes

- **Restart the service after changing the index.** The query process loads all vectors into
  memory once at startup (`state.vectors`) and never re-reads them, so vectors written by a
  later `index.ts` run are invisible until restart. This is most visible right after a
  backfill: queries return nothing with `degraded.vector: false` (not degraded — the vectors
  simply are not in the process).
- **`/stats` freshness** reports `stale` (S5-done docs not yet indexed) and `missing`
  (indexed docs no longer in the corpus). The corpus is a live target while
  `tools/analyzed-pipeline/batch.mjs` ingests, so a non-empty `stale` list is normal — the
  S5 handoff indexes each document as it finishes; a full sweep catches the rest.
- **A per-document `--target` run is judged on that document.** `index.ts --target X`
  exits 0 when X is fully embedded, regardless of chunks pending elsewhere; an unknown
  target exits 1 rather than silently succeeding on an empty scope. Backfilling the rest
  of the corpus is a separate `backfill-embeddings.ts` job.

## Development gates

`pnpm run check` runs typecheck, eslint (incl. the 710-line file cap), prettier,
oversized-file gate (700 lines hard / 500 warn, with explicit per-file opt-in
exemptions for `http.ts` / `store.ts`), the `any`-annotation budget
(`check:any-baseline`), knip, and jscpd. Two gates carry deliberate slack:

- **jscpd threshold is 1%**, not 0: the corpus of declarative schema/spec objects
  (openapi route tables, MCP tool schemas, per-type chunk builders) is
  structurally self-similar by nature; forcing those into abstractions hurts
  readability. Net duplication was 0.9% when the gate was introduced — the
  threshold exists to catch a NEW wave of copy-paste, not to demand zero.
- The `any` budget is re-registered consciously via
  `pnpm run check:any-baseline:update -- --reason "<decision>"` (see the
  search.ts split for the pattern: moved-verbatim code re-attributes counts to
  the new files).
