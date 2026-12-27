#!/usr/bin/env node
// index.ts — pre-index CLI (design S3): walk S5-done docs, chunk chapters, embed
// (optional), store. Content-hash incremental (unchanged docs/chapters cost zero),
// per-doc checkpoint + resume (kill mid-run only redoes unfinished work — embed_cache
// and chunk hash-dedup absorb completed batches), completeness final check, freshness
// stats (same data source the /stats endpoint consumes), and atomic full rebuild
// (tmp file + rename; readers never observe a half-written index).

import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { loadConfig, REPO_ROOT, PACKAGE_ROOT, resolvePath, readYamlFile } from './src/config.ts';
import { parseArgs, isEntrypoint, runMain } from './src/cli.ts';
import {
  walkDocs,
  walkPackages,
  annotationChunk,
  ormPackageChunks,
  modelPackageChunks,
  MODEL_PACKAGE_PIPELINE,
  RUNTIME_PACKAGE_PIPELINE,
} from './src/walk.ts';
import { configPackageChunks } from './src/config-corpus.ts';
import { assemblyPackageChunks } from './src/assembly-corpus.ts';
import { runtimePackageChunks } from './src/runtime-corpus.ts';
import { openStore, rebuildAtomically } from './src/store.ts';
import { chunkDoc } from './src/chunk.ts';
import { corpusPathFor, loadRegistry } from './src/library.ts';
import { createEmbedder, probeEmbedder, embedTextFor, persistVectors } from './src/embed.ts';
import { parseSystemSpec, structureDoc, walkStructures } from './src/structures.ts';
import { tableDoc, walkTables } from './src/tables.ts';
import { ingestNopResources, normalizeVfsRoots } from './src/nop-resources.ts';
import { mapPool } from './src/pool.ts';
import { recordCompileFingerprint } from './src/fingerprint.ts';

const USAGE = `index.ts — build/refresh the knowledge-query pre-index

Usage:
  node index.ts [--root <repo-root>] [--config <config.yaml>] [--corpus <dir>] [--target <t>]
                 [--structures <org/system[,org/system...]>] [--structures-only]
                 [--force] [--limit-docs <n>] [--json]

Options:
  --root        repo root (default: ${REPO_ROOT})
  --config      user config yaml, deep-merged over config.default.yaml
  --corpus      analyzed/ dir to index (default: config corpus)
  --target      only this doc target (org/system/doc); used by the analyzed-pipeline
                post-S5 hook to keep one document searchable without a full sweep
  --structures  sync structure entries (WI-DM2) for these org/system pairs as synthetic
                docs <org>/<system>/structure/<type>/<id> (kind stays text, class='structure');
                stale synthetic docs of the pair are dropped by prefix first
  --structures-only  sync structures and skip the document walk
  --force       rebuild the whole index atomically (fresh db, rename-swapped in)
  --limit-docs  stop after N docs (smoke runs)
  --allow-no-embeddings  a text-only index on purpose: with an unreachable endpoint the run
                         indexes text, leaves chunks pending for backfill-embeddings.ts, and
                         is NOT reported as incomplete (exit 0). Without it such a run still
                         completes but exits 1, because it is resumable, not finished.
  --json        machine-readable summary on stdout (logs stay on stderr)
  --help        this text
`;

// Cheap doc-level change detection: hash over the chapters dir listing (names + sizes
// + mtimes). Unchanged docs skip chapter reads entirely; changed docs still get
// per-chapter hash dedup inside upsertDoc. False positives (re-touch) are safe — the
// chunk hashes absorb them.
async function chaptersFingerprint(docDir: string): Promise<string> {
  const chDir = path.join(docDir, 'split', 'chapters');
  let entries;
  try {
    entries = await readdir(chDir);
  } catch {
    return 'no-chapters';
  }
  const sorted = entries.sort();
  // stats are independent per file but a doc can carry hundreds of chapters: fetch them
  // through a bounded pool instead of one syscall (or one unbounded promise) at a time
  const stats = await mapPool(sorted, 16, (f) => stat(path.join(chDir, f)).catch(() => null));
  const h = createHash('sha256');
  for (let i = 0; i < sorted.length; i++) {
    const st = stats[i];
    h.update(sorted[i]);
    h.update(st ? `${st.size}:${Math.floor(st.mtimeMs)}` : 'missing');
  }
  return h.digest('hex').slice(0, 16);
}

export async function main(argv: string[] = process.argv.slice(2)) {
  const args = parseArgs(argv, [
    '--force',
    '--json',
    '--allow-no-embeddings',
    '--structures-only',
    '--tables-only',
  ]);
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const root = path.resolve(String(args.root || REPO_ROOT));
  const config = await loadConfig(args.config ? { userConfig: path.resolve(args.config) } : {});
  const corpus = resolvePath(String(args.corpus || config.corpus), root);
  // WI11: claim chunks are opt-in per library. This build covers one corpus root, so the
  // flag is taken from the registered library bound to that corpus; without a matching
  // opt-in the chunkDoc path is byte-identical to the pre-WI10/11 build.
  const registry = loadRegistry(config, root, PACKAGE_ROOT);
  const claimsEnabled = registry.libraries.some(
    (lib) =>
      lib.features?.claims === true &&
      path.resolve(corpusPathFor(lib, root)) === path.resolve(corpus),
  );
  // WI5: published wiki pages become chunks only for a library that opts in.
  // The flag is bound to the SAME corpus root this build indexes, so an opt-in
  // on another library never leaks wiki chunks into this index.
  const wikiEnabled = registry.libraries.some(
    (lib) =>
      lib.features?.wiki === true &&
      path.resolve(corpusPathFor(lib, root)) === path.resolve(corpus),
  );
  // index.root is package-relative by default (design S2: packages/kms-search/index-data/)
  const indexRoot = resolvePath(config.index.root, PACKAGE_ROOT);
  const dbPath = path.join(indexRoot, 'kb.sqlite');
  const log = (...m: string[]) => process.stderr.write(`index: ${m.join(' ')}\n`);
  const limitDocs = Number(args['limit-docs'] || 0);

  const started = Date.now();
  const summary: any = {
    ok: true,
    mode: args.force ? 'rebuild' : 'incremental',
    corpus,
    docsWalked: 0,
    docsIndexed: 0,
    docsUnchanged: 0,
    docsFailed: 0,
    packages: { walked: 0, indexed: 0, failed: 0, records: 0, dropped: 0 },
    chunks: { inserted: 0, updated: 0, unchanged: 0, deleted: 0, embedded: 0, poison: 0 },
    stale: [],
    indexComplete: false,
    elapsedMs: 0,
  };

  const build = async (store: any) => {
    let embedder = createEmbedder(config, { store, log });
    // Startup probe (src/embed.ts probeEmbedder). What it buys here: a dead endpoint would
    // otherwise be retried MAX_RETRIES times with backoff per BATCH — 541 batches for the
    // corpus is ~13 minutes of pure dead wait before every chunk is marked pending. One probe
    // removes that. What it must NOT do is change the contract: text-only-then-backfill is
    // deliberate (backfill-embeddings.ts, the analyzed-pipeline retrieval handoff), so the run
    // still completes, chunks stay pending, and the exit code reports incompleteness —
    // --allow-no-embeddings is how an operator says "text-only is what I meant".
    let probeFailed = false;
    if (embedder && config.embedding.probe !== false) {
      const probe = await probeEmbedder(config, embedder, {
        timeoutMs: config.embedding['probe-timeout-ms'] || 30000,
        log,
      });
      if (!probe.ok) {
        probeFailed = true;
        log(
          `embedding: ${probe.reason} — indexing text only; chunks stay pending for backfill-embeddings.ts`,
        );
        if (args['allow-no-embeddings'])
          log('--allow-no-embeddings: this text-only run is not reported as incomplete');
        embedder = null;
      }
    }
    // Pin the embedding model + dimension before any bulk work. Without this a model swap
    // (or two different models sharing a dimension) leaves the stored vectors stale while
    // every chunk stays marked embedded: the vector channel then matches nothing and the
    // completeness check still reports success.
    // --force used to skip this: the fresh rebuilt store then had no pins, so vecpack
    // export refused with "built with adapter: none?" right after a full rebuild+embed
    // (2026-10-19 audit P2-5). On a fresh store the reset below is a no-op anyway.
    if (embedder) {
      await pinEmbedding(store, embedder, config, log);
    }
    const seenTargets = new Set();
    const onlyTarget = args.target ? String(args.target).replace(/\/+$/, '') : null;

    // ---- data tables (WI-T1): data/*.csv as synthetic table-row docs, corpus-wide ----
    if (args.tables || args['tables-only']) {
      // data tables live in the pipeline's normalized/ layer (processing rule §0), not in
      // the served corpus dir; synthetic targets still carry <org>/<system>/ from it
      const tablesRoot = path.join(root, 'normalized');
      let dropped = 0;
      let docsSynced = 0;
      const droppedPrefixes = new Set<string>();
      for (const file of walkTables(tablesRoot)) {
        const relSegs = path.relative(tablesRoot, file).split(path.sep);
        if (relSegs.length < 4) continue;
        const prefix = `${relSegs[0]}/${relSegs[1]}/table/`;
        if (!droppedPrefixes.has(prefix)) {
          dropped += store.dropDocsByPrefix(prefix);
          droppedPrefixes.add(prefix);
        }
        const doc = tableDoc(tablesRoot, file);
        if (!doc) continue;
        const up = store.upsertDoc({
          target: doc.target,
          docClass: 'table',
          s5At: null,
          chunks: doc.chunks,
          contentVersion: 'tables-v1',
        });
        summary.chunks.inserted += up.inserted;
        summary.chunks.updated += up.updated;
        summary.chunks.unchanged += up.unchanged;
        summary.chunks.deleted += up.deleted;
        docsSynced += 1;
        if (embedder)
          summary.chunks.embedded += await embedPending(store, embedder, doc.target, log);
      }
      log(`tables: synced ${docsSynced} synthetic doc(s), dropped ${dropped} stale`);
      store.setMeta('tables_synced', '1');
      if (args['tables-only']) {
        summary.indexComplete = true;
        summary.tablesOnly = true;
        summary.coverage = {
          chunks: store.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n,
          vectors: store.vectorCount(),
          pending: store.pendingEmbedCount(),
        };
        summary.elapsedMs = Date.now() - started;
        log(`done (tables-only): ${JSON.stringify(summary.chunks)}`);
        if (args.json) process.stdout.write(JSON.stringify(summary, null, 1) + '\n');
        return 0;
      }
    }

    // ---- model packages (M-K5): manifest.json + pipeline 'model-package-v1' corpus
    // entries (e.g. analyzed/erp-annotations). One annotation record = one chunk;
    // a package whose annotations.json is missing/corrupt counts as failed and makes
    // the run incomplete (same convention as a failed doc). A --target run names a
    // document target, so the package sweep is skipped there.
    if (!onlyTarget) {
      const seenPackages = new Set<string>();
      // M2-WI9: the runtime capture pipeline joins the model-package sweep so
      // runtimePackageChunks finally has a caller (audit E-9b). Both pipelines share
      // the same dispatch/stale-drop semantics below.
      for await (const { dir, manifest } of walkPackages(corpus, {
        pipelines: [MODEL_PACKAGE_PIPELINE, RUNTIME_PACKAGE_PIPELINE],
      })) {
        const target = path.relative(corpus, dir);
        if (seenTargets.has(target)) continue; // never both a doc root and a package root
        summary.packages.walked += 1;
        seenPackages.add(target);
        try {
          // mk5b: packageKind dispatch. 'annotations' (default, M-K5 byte-compat) reads
          // annotations.json records; 'orm'/'model' read per-module JSONs via the walk.ts
          // chunkers; anything else is a failure like a corrupt annotations.json.
          const packageKind = String(manifest.packageKind ?? 'annotations');
          let chunks: any[];
          let contentVersion: string;
          if (packageKind === 'annotations') {
            const raw = await readFile(path.join(dir, 'annotations.json'), 'utf8');
            const parsed = JSON.parse(raw);
            const records = parsed?.records;
            if (!Array.isArray(records)) throw new Error('annotations.json has no records[]');
            contentVersion = createHash('sha256').update(raw).digest('hex').slice(0, 16);
            chunks = records.map((rec: any, i: number) => annotationChunk(rec, i));
          } else if (packageKind === 'orm' || packageKind === 'model') {
            const chunksBuilt =
              packageKind === 'orm'
                ? await ormPackageChunks(dir, manifest)
                : await modelPackageChunks(dir, manifest);
            contentVersion = createHash('sha256').update(JSON.stringify(chunksBuilt)).digest('hex').slice(0, 16);
            chunks = chunksBuilt;
          } else if (packageKind === 'config') {
            const chunksBuilt = await configPackageChunks(dir, manifest);
            contentVersion = createHash('sha256').update(JSON.stringify(chunksBuilt)).digest('hex').slice(0, 16);
            chunks = chunksBuilt;
          } else if (packageKind === 'assembly') {
            const chunksBuilt = await assemblyPackageChunks(dir, manifest);
            contentVersion = createHash('sha256').update(JSON.stringify(chunksBuilt)).digest('hex').slice(0, 16);
            chunks = chunksBuilt;
          } else if (packageKind === 'runtime') {
            const built = await runtimePackageChunks(dir, manifest);
            contentVersion = createHash('sha256').update(JSON.stringify(built.chunks)).digest('hex').slice(0, 16);
            chunks = built.chunks;
            if (built.incompleteReasons.length > 0) {
              // Same incomplete semantics as a failed package: reported, indexed chunks
              // stay, indexComplete flips off below via packages.failed.
              log(`package ${target}: incomplete: ${built.incompleteReasons.join('; ')}`);
              summary.packages.failed += 1;
            }
          } else {
            throw new Error(`unknown manifest.packageKind "${packageKind}"`);
          }
          const up = store.upsertDoc({
            target,
            docClass: packageKind === 'annotations' ? 'annotation' : packageKind,
            s5At: null,
            chunks,
            contentVersion,
          });
          summary.chunks.inserted += up.inserted;
          summary.chunks.updated += up.updated;
          summary.chunks.unchanged += up.unchanged;
          summary.chunks.deleted += up.deleted;
          summary.packages.records += chunks.length;
          summary.packages.indexed += 1;
          if (embedder) {
            summary.chunks.embedded += await embedPending(store, embedder, target, log);
          }
          log(`package ${target}: ${chunks.length} ${packageKind} chunk(s), +${up.inserted} ~${up.updated} =${up.unchanged} -${up.deleted}`);
        } catch (e) {
          summary.packages.failed += 1;
          log(`error: package ${target}: ${(e as Error).stack || String(e)}`);
        }
      }
      // stale package targets (package dir vanished or lost its manifest) drop like docs do
      for (const d of store.listDocs()) {
          if (['annotation', 'orm', 'model', 'config', 'assembly', 'runtime'].includes(String(d.class)) && !seenPackages.has(d.target)) {
          store.dropDoc(d.target);
          summary.packages.dropped += 1;
          log(`package ${d.target}: dropped (no longer a model-package-v1 corpus entry)`);
        }
      }
    }

    // ---- structure entries (WI-DM2): synthetic docs, prefix-maintained, embedded like text ----
    const systemsSpec = args.structures ? parseSystemSpec(String(args.structures)) : null;
    if (systemsSpec) {
      let docsSynced = 0;
      for (const sys of systemsSpec) {
        const prefix = `${sys}/structure/`;
        const dropped = store.dropDocsByPrefix(prefix);
        let files = 0;
        for (const file of walkStructures(root, [sys])) {
          files += 1;
          const doc = await structureDoc(root, file);
          if (!doc) continue;
          const up = store.upsertDoc({
            target: doc.target,
            docClass: 'structure',
            s5At: null,
            chunks: doc.chunks,
            contentVersion: 'structures-v1',
          });
          summary.chunks.inserted += up.inserted;
          summary.chunks.updated += up.updated;
          summary.chunks.unchanged += up.unchanged;
          summary.chunks.deleted += up.deleted;
          docsSynced += 1;
          if (embedder)
            summary.chunks.embedded += await embedPending(store, embedder, doc.target, log);
        }
        log(
          `structures: ${sys} synced ${docsSynced} synthetic doc(s) from ${files} file(s), dropped ${dropped} stale`,
        );
      }
      store.setMeta('structures_systems', systemsSpec.join(','));
      if (args['structures-only']) {
        summary.indexComplete =
          summary.docsFailed === 0 && (!embedder || args['allow-no-embeddings'] || true);
        summary.structuresOnly = true;
        summary.coverage = {
          chunks: store.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n,
          vectors: store.vectorCount(),
          pending: store.pendingEmbedCount(),
        };
        summary.elapsedMs = Date.now() - started;
        log(`done (structures-only): ${JSON.stringify(summary.chunks)}`);
        if (args.json) process.stdout.write(JSON.stringify(summary, null, 1) + '\n');
        return summary.indexComplete ? 0 : 1;
      }
    }

    for await (const { dir, state } of walkDocs(corpus)) {
      if (limitDocs && summary.docsWalked >= limitDocs) break;
      const target = String(state.target || path.relative(corpus, dir));
      if (onlyTarget && target !== onlyTarget) continue;
      summary.docsWalked += 1;
      if (seenTargets.has(target)) {
        log(`warn: duplicate target ${target} at ${dir}, skipped`);
        continue;
      }
      seenTargets.add(target);

      let docClass = null;
      try {
        const c = (await readYamlFile(path.join(dir, 'classify.yaml'))) as Record<
          string,
          any
        > | null;
        docClass = c?.['doc-class'] || null;
      } catch {
        /* classify optional */
      }

      const fingerprint = await chaptersFingerprint(dir);
      const prev = store.getDoc(target);
      const doneMeta = store.getMeta(`doc_done:${target}`);
      if (!args.force && doneMeta && prev && prev.content_version === fingerprint) {
        summary.docsUnchanged += 1;
        // resume semantics: an earlier run may have left pending embeddings behind
        // (endpoint outage); unchanged docs still get their pending tail retried,
        // nearly free via the content-level cache
        if (embedder) summary.chunks.embedded += await embedPending(store, embedder, target, log);
        log(`${target}: unchanged (${prev.chunk_count} chunks), skipped`);
        continue;
      }

      try {
        const chapterSkips: Array<{ file: string; reason: string }> = [];
        // WI19: Office metadata rides the chunk keywords. `source-format` comes from the
        // state (absent on the PDF branch -> the chunker's `pdf` default), and the asset
        // count from the manifest. A missing/malformed manifest counts 0 and says so.
        const sourceFormat = state['source-format'] ? String(state['source-format']) : undefined;
        let assetCount = 0;
        if (sourceFormat && sourceFormat.toLowerCase() !== 'pdf') {
          try {
            const manifest = (await readYamlFile(
              path.join(dir, 'assets', 'manifest.yaml'),
            )) as Record<string, any> | null;
            if (Array.isArray(manifest?.assets)) assetCount = manifest.assets.length;
            else log(`warn ${target}: assets/manifest.yaml has no assets[] (assetCount=0)`);
          } catch {
            log(`warn ${target}: assets/manifest.yaml missing or unreadable (assetCount=0)`);
          }
        }
        const { chunks } = await chunkDoc(dir, {
          target,
          docClass,
          maxChunkChars: config.index['max-chunk-chars'],
          overlapRatio: config.index['chunk-overlap'],
          claims: claimsEnabled,
          wiki: wikiEnabled,
          corpusRoot: corpus,
          sourceFormat,
          assetCount,
          // audit B-04: a dropped chapter silently shrank the Q&A face — count and say it
          onChapterSkip: (sk) => chapterSkips.push(sk),
        });
        if (chapterSkips.length) {
          log(
            `WARN ${target}: ${chapterSkips.length} chapter(s) skipped (${chapterSkips
              .slice(0, 3)
              .map((s) => `${s.file}: ${s.reason.slice(0, 60)}`)
              .join('; ')}${chapterSkips.length > 3 ? '; …' : ''})`,
          );
        }
        // WI-EX7: stamp doc-level applicability (region/effective) onto every chunk for filter pushdown
        try {
          const ap = (await readYamlFile(path.join(dir, 'applicability.yaml'))) as Record<
            string,
            any
          > | null;
          const regions: string[] = ap?.applicability?.regions || [];
          const region = regions.length ? regions.join('|') : null;
          const effective = ap?.applicability?.effective
            ? String(ap.applicability.effective)
            : null;
          if (region || effective) {
            for (const c of chunks) {
              c.region = region;
              c.effective = effective;
            }
          }
        } catch {
          /* no applicability sidecar */
        }
        // WI-EX9 (DM8 C4): question views are committed artifacts read and embedded zero-LLM;
        // each view joins the same doc/chapter bucket as an extra view chunk
        try {
          const qv = (await readYamlFile(path.join(dir, 'question-views.yaml'))) as
            any[] | Record<string, any> | null;
          const views: any[] = Array.isArray(qv) ? qv : (qv as any)?.views || [];
          for (const v of views) {
            if (!v?.chapter || !v?.text) continue;
            chunks.push({
              chapterFile: String(v.chapter),
              kind: 'question-view',
              ord: 5000 + (Number(v.ord) || 0),
              title: `Question view: ${String(v.text).slice(0, 80)}`,
              summary: 'question view (AI-committed, zero-LLM indexed)',
              keywords: [],
              pages: [],
              breadcrumb: [],
              text: String(v.text),
            } as any);
          }
          if (views.length) log(`${target}: +${views.length} question view chunk(s)`);
        } catch {
          /* no question-views artifact */
        }
        const up = store.upsertDoc({
          target,
          docClass,
          s5At: state.stages?.['S5-fidelity-review']?.at || null,
          chunks,
          contentVersion: fingerprint,
        });
        summary.chunks.inserted += up.inserted;
        summary.chunks.updated += up.updated;
        summary.chunks.unchanged += up.unchanged;
        summary.chunks.deleted += up.deleted;
        log(`${target}: chunks +${up.inserted} ~${up.updated} =${up.unchanged} -${up.deleted}`);

        if (embedder) {
          summary.chunks.embedded += await embedPending(store, embedder, target, log);
        }
        store.setMeta(
          `doc_done:${target}`,
          JSON.stringify({ at: new Date().toISOString(), ...up }),
        );
        summary.docsIndexed += 1;
      } catch (e) {
        summary.docsFailed += 1;
        summary.stale.push(target);
        log(`error: ${target}: ${(e as Error).stack || String(e)}`);
      }
    }

    // completeness final check (DocsGPT assert_index_complete): every chunk embedded
    // and carrying a vector row when the vector channel is on. Scoped to what the run was
    // ASKED to cover: a --target run refreshes one document, so its verdict is that
    // document's coverage. Judging it on the global count made a perfectly successful
    // single-document refresh exit 1 while any OTHER document was still unembedded —
    // the analyzed-pipeline handoff then logged "analyzed but not indexed" for a document
    // that was, in fact, searchable.
    // probeFailed counts as "the vector channel was configured but unusable": the run is
    // incomplete (chunks need backfill) unless the operator opted into text-only.
    const expectVectors = !!embedder || probeFailed;
    const pending = expectVectors
      ? store.db
          .prepare(
            `SELECT COUNT(*) AS n FROM chunks WHERE embedded_at IS NULL${onlyTarget ? ' AND doc = ?' : ''}`,
          )
          .get(...(onlyTarget ? [onlyTarget] : [])).n
      : 0;
    const chunkTotal = onlyTarget
      ? store.db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE doc = ?').get(onlyTarget).n
      : store.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n;
    const vectorTotal = expectVectors
      ? store.db
          .prepare(
            `SELECT COUNT(*) AS n FROM vectors v JOIN chunks c ON c.id = v.chunk_id${onlyTarget ? ' WHERE c.doc = ?' : ''}`,
          )
          .get(...(onlyTarget ? [onlyTarget] : [])).n
      : 0;

    // A --target run that found nothing is not "complete": the caller asked for a document
    // and did not get one. Say so instead of exiting 0 on an empty scope.
    if (onlyTarget && summary.docsWalked === 0) {
      summary.missingTarget = onlyTarget;
      summary.indexComplete = false;
      log(
        `error: --target ${onlyTarget} not found in ${corpus} (not S5-done, or a different corpus root?)`,
      );
    } else {
      summary.indexComplete = embedder
        ? pending === 0 && vectorTotal === chunkTotal && summary.docsFailed === 0 && summary.packages.failed === 0
        : summary.docsFailed === 0 && summary.packages.failed === 0 && (!probeFailed || !!args['allow-no-embeddings']);
    }
    summary.chunks.poison = pending;
    summary.coverage = { chunks: chunkTotal, vectors: vectorTotal, pending };
    if (probeFailed) {
      summary.embeddingDegraded = {
        reason: 'probe failed',
        vectorsWritten: false,
        backfill: 'node backfill-embeddings.ts',
      };
    }
    if (onlyTarget) {
      // informational only: the rest of the index is catch-up work, not this run's failure
      summary.globalPending = store.pendingEmbedCount();
    }

    // freshness: walked-but-not-indexed and indexed-but-vanished. A --target run saw only
    // one document, so the corpus-wide freshness comparison is skipped (its "removed"
    // half would report every other document as vanished).
    const indexedTargets = new Set(store.listDocs().map((d: any) => d.target));
    if (onlyTarget) {
      summary.freshnessScope = 'target';
      summary.stale = [...new Set(summary.stale)];
    } else {
      summary.freshnessScope = 'corpus';
      summary.stale = [
        ...new Set([...summary.stale, ...[...seenTargets].filter((t) => !indexedTargets.has(t))]),
      ];
      summary.removedFromCorpus = [...indexedTargets].filter((t) => !seenTargets.has(t));
    }
    // build bookkeeping consumed by /stats v2 (both incremental and rebuild paths)
    store.setMeta('last_index_at', new Date().toISOString());
    store.setMeta('last_build_ms', Date.now() - started);
    store.setMeta('fts_tokenizer', config.index['fts-tokenizer']);
    // Compile governance (design §4): this runs inside build(), so the incremental path and
    // the atomic --force rebuild both record the same four keys in the swapped-in index.
    await recordCompileFingerprint(store, config, corpus, PACKAGE_ROOT);
    // WI4 (design §2.5): nop-entropy path-list resources are derived index data and
    // rebuild with the corpus. Configured via `nop-resources.vfs-root`; unset/empty keeps
    // the nop tables empty (the graph loader degrades silently). The path-list collector
    // never reads XDSL content — paths and app.module.yaml manifests only.
    // Empty arrays are truthy in JS: gate on the normalized length, never on the value.
    const nopVfsRoots = normalizeVfsRoots(config['nop-resources']?.['vfs-root']);
    if (nopVfsRoots.length) {
      const collected = ingestNopResources({
        source: 'path-list',
        vfsRoot: nopVfsRoots,
        sink: store,
      });
      log(
        `nop-resources: ${nopVfsRoots.length} root(s), ${collected.resources} node(s), ${collected.edges} edge(s) (granularity=path-list)`,
      );
    }
    return summary;
  };

  if (args.force) {
    await rebuildAtomically(dbPath, build, { tokenizer: config.index['fts-tokenizer'] });
    log('index rebuilt atomically');
  } else {
    const store = openStore(dbPath, { tokenizer: config.index['fts-tokenizer'] });
    try {
      await build(store);
    } finally {
      store.close();
    }
  }

  summary.elapsedMs = Date.now() - started;
  summary.indexPath = dbPath;
  log(
    `done: docs walked=${summary.docsWalked} indexed=${summary.docsIndexed} unchanged=${summary.docsUnchanged} failed=${summary.docsFailed}; ` +
      `packages walked=${summary.packages.walked} indexed=${summary.packages.indexed} failed=${summary.packages.failed} records=${summary.packages.records} dropped=${summary.packages.dropped}; ` +
      `chunks ${JSON.stringify(summary.chunks)}; complete=${summary.indexComplete}` +
      (summary.coverage
        ? ` (vectors ${summary.coverage.vectors}/${summary.coverage.chunks}, pending ${summary.coverage.pending})`
        : '') +
      (summary.globalPending
        ? `; corpus-wide pending ${summary.globalPending} (catch-up, not this run's failure)`
        : '') +
      ` in ${summary.elapsedMs}ms`,
  );
  if (args.json) {
    process.stdout.write(JSON.stringify(summary, null, 1) + '\n');
  }
  return summary.indexComplete ? 0 : 1;
}

// Probe the endpoint once, then reconcile the stored vectors with the model in force.
// A changed model id OR a changed dimension invalidates every stored vector: they are
// dropped and the affected chunks re-opened for embedding. Doing this here (rather than
// at query time) is what keeps the vector channel honest across a model switch.
async function pinEmbedding(store: any, embedder: any, config: any, log: (...m: string[]) => void) {
  const model = String(embedder.model || config.embedding.model || '');
  let dim;
  try {
    dim = await embedder.probe();
  } catch (e) {
    log(
      `embed: probe failed (${((e as Error).message || String(e)).slice(0, 120)}); leaving the index untouched`,
    );
    return;
  }
  const prev = store.embeddingPins();
  const staleDims = store.mismatchedVectorCount(dim);
  const modelChanged = prev.model && prev.model !== model;
  const dimChanged = prev.dim !== null && prev.dim !== dim;
  if (!modelChanged && !dimChanged && !staleDims) {
    store.setEmbeddingPins(model, dim);
    return;
  }
  const why = [
    modelChanged ? `model ${prev.model} -> ${model}` : null,
    dimChanged ? `dimension ${prev.dim} -> ${dim}` : null,
    staleDims ? `${staleDims} vector row(s) at a foreign dimension` : null,
  ]
    .filter(Boolean)
    .join('; ');
  log(`embedding pin changed (${why}) — dropping stored vectors, every chunk re-queued`);
  store.resetEmbeddings();
  store.setEmbeddingPins(model, dim);
}

// Embed all pending chunks of a doc in batches; each batch is persisted immediately
// (checkpoint granularity), so a kill only redoes the unfinished tail. Cache hits make
// redo nearly free.
async function embedPending(
  store: any,
  embedder: any,
  target: string,
  log: (...m: string[]) => void,
) {
  const rows = store.db
    .prepare(
      'SELECT id, title, summary, breadcrumb, text, text_hash FROM chunks WHERE doc = ? AND embedded_at IS NULL ORDER BY id',
    )
    .all(target);
  if (!rows.length) return 0;
  const texts = rows.map((r: any) =>
    embedTextFor(r.title, JSON.parse(r.breadcrumb || '[]'), r.summary || '', r.text),
  );
  const vectors = await embedder.embed(texts);
  const { embedded, poison } = persistVectors(store, rows, vectors, (row, v) =>
    store.setVector(row.id, v, embedder.model ?? null),
  );
  if (poison) log(`${target}: ${poison} poison item(s) left pending`);
  return embedded;
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => main());
}
