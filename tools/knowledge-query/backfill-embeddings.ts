#!/usr/bin/env node
// backfill-embeddings.ts — supplementary vector coverage tool (design S10.3).
//
// The pre-index can be built with `embedding.adapter: none`, which leaves every chunk
// without a vector while the index still reports itself complete. This tool exists for
// exactly that situation, and for the two ways a populated index silently loses its vector
// channel:
//
//   1. no embeddings ever ran            -> chunks have embedded_at IS NULL, vectors empty
//   2. the embedding model changed       -> vectors exist but encode a different space
//   3. the embedding DIMENSION changed   -> same
//
// Cases 2 and 3 are the dangerous ones: `index.ts` marks chunks embedded once and never
// revisits them, and the vector channel skips any row whose length differs from the query
// vector — so the index looks complete, the vector channel returns nothing, and nothing
// reports an error. This tool reconciles the stored vectors with the configured model
// before embedding, so that state is repaired rather than discovered later.
//
// It is resumable and idempotent: work is checkpointed per batch, already-embedded chunks
// are skipped, and a re-run only pays for what is still missing.
//
// Usage:
//   node backfill-embeddings.ts [--check] [--json] [--batch <n>] [--purge-cache]
//                                [--config <yaml>] [--index-root <dir>] [--limit <n>]
//
// Exit codes: 0 coverage complete (or --check found nothing to do)
//              1 coverage incomplete / embedding failed
//              2 configuration or usage error

import path from 'node:path';
import { loadConfig, PACKAGE_ROOT, resolvePath } from './src/config.ts';
import { parseArgs, isEntrypoint, runMain } from './src/cli.ts';
import { openStore } from './src/store.ts';
import { createEmbedder, embedTextFor, persistVectors } from './src/embed.ts';

const TOOL = 'backfill-embeddings';

const USAGE = `${TOOL} — bring the pre-index to full vector coverage

Usage:
  node backfill-embeddings.ts [options]

Options:
  --check         report coverage only; never embed (exit 1 when gaps exist)
  --json          machine-readable report on stdout (logs stay on stderr)
  --batch <n>     embeddings per request (default: config.index.embed-batch)
  --limit <n>     embed at most n chunks this run (resumable; for paced catch-up)
  --purge-cache   also drop the content-level embedding cache before running
  --config <yaml> user config deep-merged over config.default.yaml
  --index-root <dir>
                 index artifacts dir (default: config.index.root)
  --help          this text

Exit codes: 0 complete · 1 incomplete · 2 usage/config error
`;

export async function main(argv: string[] = process.argv.slice(2)) {
  const args = parseArgs(argv, ['--check', '--json', '--purge-cache']);
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const log = (...m: string[]) => process.stderr.write(`${TOOL}: ${m.join(' ')}\n`);
  const config = await loadConfig(
    args.config ? { userConfig: path.resolve(String(args.config)) } : {},
  );
  const indexRoot = args['index-root']
    ? resolvePath(String(args['index-root']), PACKAGE_ROOT)
    : resolvePath(config.index.root, PACKAGE_ROOT);
  const dbPath = path.join(indexRoot, 'kb.sqlite');

  const embedder = createEmbedder(config, { log });
  if (!embedder) {
    log(
      'embedding.adapter is "none" — set it to openai-compat (and an endpoint/model) before backfilling',
    );
    return 2;
  }

  const store = openStore(dbPath, { tokenizer: config.index['fts-tokenizer'] });
  try {
    const batch = Math.max(1, Number(args.batch || config.index['embed-batch'] || 32));
    const limit = args.limit ? Number(args.limit) : 0;
    const report: any = {
      ok: false,
      indexPath: dbPath,
      checkOnly: Boolean(args.check),
      model: null,
      dim: null,
      pins: null,
      reconciliation: null,
      coverage: { chunks: 0, vectors: 0, pending: 0, docs: 0, docsWithoutVectors: 0 },
      embedded: 0,
      poison: 0,
      truncated: false,
    };

    // ---- reconcile the stored vectors with the configured model ----
    const model = String(embedder.model || config.embedding.model || '');
    let dim;
    try {
      dim = await embedder.probe();
    } catch (e) {
      log(`endpoint probe failed: ${((e as Error).message || String(e)).slice(0, 160)}`);
      log(
        'check the endpoint is reachable (e.g. `omlx status`) and the model id is served by /v1/models',
      );
      report.error = 'probe-failed';
      emit(report, args.json);
      return 1;
    }
    report.model = model;
    report.dim = dim;
    report.pins = store.embeddingPins();

    const prev = store.embeddingPins();
    const staleDims = store.mismatchedVectorCount(dim);
    const modelChanged = Boolean(prev.model) && prev.model !== model;
    const dimChanged = prev.dim !== null && prev.dim !== dim;
    if (modelChanged || dimChanged || staleDims) {
      report.reconciliation = {
        action: 'reset',
        reasons: [
          modelChanged ? `model changed: ${prev.model} -> ${model}` : null,
          dimChanged ? `dimension changed: ${prev.dim} -> ${dim}` : null,
          staleDims ? `${staleDims} vector row(s) stored at a foreign dimension` : null,
        ].filter(Boolean),
      };
      log(`repairing stale vectors: ${report.reconciliation.reasons.join('; ')}`);
      if (!args.check) {
        store.resetEmbeddings();
        store.setEmbeddingPins(model, dim);
        log(`vectors dropped, all chunks re-queued for embedding at dim=${dim}`);
      }
    } else {
      report.reconciliation = { action: 'none', reasons: [] };
      if (!args.check) store.setEmbeddingPins(model, dim);
    }

    // ---- coverage census ----
    const coverage = store.embeddingCoverage();
    const totals = store.db
      .prepare(
        `SELECT COUNT(*) AS chunks,
              (SELECT COUNT(*) FROM vectors) AS vectors,
              (SELECT COUNT(*) FROM chunks WHERE embedded_at IS NULL) AS pending
       FROM chunks`,
      )
      .get() as unknown as { chunks: number; vectors: number; pending: number };
    const docsWithoutVectors = coverage.filter((r) => r.vectors === 0).map((r) => r.doc);
    report.coverage = {
      chunks: totals.chunks,
      vectors: totals.vectors,
      pending: totals.pending,
      docs: coverage.length,
      docsWithoutVectors: docsWithoutVectors.length,
    };
    report.docsWithoutVectorsSample = docsWithoutVectors.slice(0, 10);

    log(
      `coverage: ${report.coverage.vectors}/${report.coverage.chunks} chunks vectorized, ` +
        `${report.coverage.pending} pending, ${report.coverage.docsWithoutVectors} docs with no vector support at all`,
    );

    if (args.check) {
      report.ok =
        report.coverage.pending === 0 && report.coverage.vectors === report.coverage.chunks;
      log(
        report.ok
          ? 'coverage complete'
          : 'coverage incomplete — re-run without --check to backfill',
      );
      emit(report, args.json);
      return report.ok ? 0 : 1;
    }

    if (args['purge-cache']) {
      store.db.exec('DELETE FROM embed_cache');
      log('embedding cache purged');
    }

    // ---- embed every pending chunk, checkpointed per batch ----
    const startedAt = Date.now();
    let processed = 0;
    // Poison rows stay embedded_at IS NULL (persistVectors design), so the plain SELECT
    // re-fetches them forever: a whole-batch poison (endpoint down mid-run / deterministic
    // 413) looped in place with no --limit to stop it (2026-10-19 audit P2-4). Track the
    // ids we already tried this run and skip them next round; a row is only retried on a
    // future process run (fresh endpoint state).
    const tried = new Set<number>();
    while (true) {
      const remaining = limit ? limit - processed : batch;
      if (remaining <= 0) {
        report.truncated = true;
        break;
      }
      const size = Math.min(batch, remaining);
      const rows = (
        store.db
          .prepare(
            `SELECT id, title, summary, breadcrumb, text FROM chunks WHERE embedded_at IS NULL ORDER BY id LIMIT ?`,
          )
          .all(size + tried.size) as unknown as Array<{
          id: number;
          title: string;
          summary: string;
          breadcrumb: string;
          text: string;
        }>
      ).filter((r) => !tried.has(r.id)) as Array<{
        id: number;
        title: string;
        summary: string;
        breadcrumb: string;
        text: string;
      }>;
      if (!rows.length) break;

      const texts = rows.map(
        (r: { id: number; title: string; summary: string; breadcrumb: string; text: string }) =>
          embedTextFor(r.title, JSON.parse(r.breadcrumb || '[]'), r.summary || '', r.text),
      );
      for (const r of rows) tried.add(r.id);
      const vectors = await embedder.embed(texts);
      const { embedded, poison } = persistVectors(store, rows, vectors, (row, v) => {
        store.setVector(row.id, v);
        store.db.prepare('UPDATE chunks SET embedded_at = ? WHERE id = ?').run(Date.now(), row.id);
      });
      report.embedded += embedded;
      report.poison += poison;
      processed += rows.length;
      if (poison) {
        log(
          `${poison} poison item(s) left pending in this batch (skipped for the rest of this run)`,
        );
      }
      const after = (
        store.db
          .prepare('SELECT COUNT(*) AS n FROM chunks WHERE embedded_at IS NULL')
          .get() as unknown as { n: number }
      ).n;
      log(
        `+${embedded} embedded (${report.embedded} total, ${after} pending)` +
          `${elapsed(startedAt)} · batch ${size}`,
      );
      if (rows.length < size) break;
    }

    store.setMeta('last_embed_at', new Date().toISOString());
    const finalVectors = (
      store.db.prepare('SELECT COUNT(*) AS n FROM vectors').get() as unknown as { n: number }
    ).n;
    const finalChunks = (
      store.db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as unknown as { n: number }
    ).n;
    const finalPending = (
      store.db
        .prepare('SELECT COUNT(*) AS n FROM chunks WHERE embedded_at IS NULL')
        .get() as unknown as { n: number }
    ).n;
    report.coverage = {
      ...report.coverage,
      vectors: finalVectors,
      chunks: finalChunks,
      pending: finalPending,
    };
    report.ok = finalPending === 0 && finalVectors === finalChunks;
    report.elapsedMs = Date.now() - startedAt;
    log(
      report.ok
        ? `done: ${finalVectors}/${finalChunks} chunks vectorized at dim=${dim} in ${Math.round(report.elapsedMs / 1000)}s`
        : `incomplete: ${finalPending} pending, ${finalVectors}/${finalChunks} vectorized`,
    );
    emit(report, args.json);
    return report.ok ? 0 : 1;
  } finally {
    store.close();
  }
}

function elapsed(startedAt: number): string {
  const s = Math.round((Date.now() - startedAt) / 1000);
  return s < 60 ? ` · ${s}s` : ` · ${Math.floor(s / 60)}m${s % 60}s`;
}

function emit(report: any, asJson: any): void {
  if (asJson) process.stdout.write(JSON.stringify(report, null, 1) + '\n');
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => main(), { errorExit: 2 });
}
