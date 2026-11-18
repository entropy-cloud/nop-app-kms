#!/usr/bin/env node
// vecpack.ts — export/import the one index input that cannot be recomputed on a machine
// without an embedding model.
//
//   export   read vectors out of an existing index into a single portable file
//   import   fill vectors into an index built WITHOUT a model, by embed-input key
//   verify   report what a pack would cover against the current index (no writes)
//
// The deploy story this exists for: the repo carries the corpus and the code; the machine
// that serves it may have no model, no GPU and no network. `node index.ts` alone then
// yields the full-text channel only. Import a pack and the vector channel comes back with
// the recall the authoring machine measured — no model required.
//
// Ordering matters and is checked, not assumed:
//   1. node index.ts            (adapter: none is fine — chunks + FTS only)
//   2. node vecpack.ts import --pack vectors.kqvpack
//   3. node server.ts serve
//
// Reuse rules (all enforced, none guessed): identical model + dimension, and an identical
// embed-input key. A chunker change or an edited chapter does not match and stays pending —
// visible in /stats coverage instead of silently answered by the wrong vector.

import { closeSync, openSync, statSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, PACKAGE_ROOT, resolvePath } from './src/config.ts';
import { parseArgs, isEntrypoint, runMain, type CliArgs } from './src/cli.ts';
import { type AppConfig } from './src/types.ts';
import { openStore, sweepStaleRebuildFiles, type Store } from './src/store.ts';
import { embedCacheKeyForChunk } from './src/embed.ts';
import {
  EMBED_TEXT_RECIPE,
  EMBED_TEXT_RECIPE_VERSION,
  readBlock,
  readPackHeader,
  writePackFile,
  type ChunkRow,
  type PackCorpus,
} from './src/vecpack.ts';

const USAGE = `vecpack.ts — export/import/verify the embedding vectors as one portable file

Usage:
  node vecpack.ts export --out <file.kqvpack> [--quant int8|float32] [--target <t>]
  node vecpack.ts import --pack <file.kqvpack> [--force] [--json]
  node vecpack.ts verify --pack <file.kqvpack> [--json]

Options:
  --out       output pack path (export)
  --pack      pack path (import/verify)
  --quant     int8 (default, ~1/4 the size) or float32 (lossless) — export only
  --target    only this doc target (org/system/doc) — export only
  --force     import even when the pack's model/dimension differ from the index's pins
  --json      machine-readable result on stdout
`;

type Args = CliArgs;

const log = (...m: string[]) => process.stderr.write(`[vecpack] ${m.join(' ')}\n`);

// --config must reach loadConfig: without it every run silently fell back to the package
// defaults and touched the REAL index-data instead of the caller's database.
async function load(args: Args) {
  return loadConfig(args.config ? { userConfig: path.resolve(String(args.config)) } : {});
}

let currentChunker = { maxChars: -1, overlap: -1 };

// Resolve the index database a pack operates on; null (with a log) when it is absent.
async function resolveIndex(args: Args): Promise<{ config: AppConfig; dbPath: string } | null> {
  const config = await load(args);
  const dbPath = path.join(resolvePath(config.index.root, PACKAGE_ROOT), 'kb.sqlite');
  sweepStaleRebuildFiles(dbPath);
  if (!statSync(dbPath, { throwIfNoEntry: false })) {
    log(`no index at ${dbPath} — run: node index.ts first (adapter: none is enough)`);
    return null;
  }
  return { config, dbPath };
}

// Chunker parameters that decide an embed-input key; the pack records them so an import
// against a differently-chunked index is refused rather than silently mismatched.
function chunkerFromConfig(config: AppConfig): { maxChars: number; overlap: number } {
  return {
    maxChars: config.index['max-chunk-chars'],
    overlap: config.index['chunk-overlap'],
  };
}

function corpusBlock(config: any): PackCorpus {
  return {
    tokenizer: String(config.index?.['fts-tokenizer'] ?? 'trigram'),
    'max-chunk-chars': Number(config.index?.['max-chunk-chars'] ?? 0),
    'chunk-overlap': Number(config.index?.['chunk-overlap'] ?? 0),
    'embed-text': EMBED_TEXT_RECIPE,
    'embed-text-recipe-version': EMBED_TEXT_RECIPE_VERSION,
  };
}

// Embed-input key of a chunk, computed from its own columns (never from chunks.text_hash,
// which is the change-detection hash over the raw body and a different domain).
function keyOf(
  store: Store,
  row: { title: string | null; breadcrumb: string | null; summary: string | null; text: string },
): string {
  return embedCacheKeyForChunk({
    title: row.title,
    breadcrumb: row.breadcrumb ? JSON.parse(row.breadcrumb) : [],
    summary: row.summary,
    text: row.text,
  });
}

function vectoredRows(store: Store, onlyTarget: string | null): ChunkRow[] {
  const sql = `SELECT c.id AS id, c.doc AS doc, c.chapter_file AS chapter_file, c.kind AS kind,
                      c.ord AS ord, c.title AS title, c.breadcrumb AS breadcrumb,
                      c.summary AS summary, c.text AS text
               FROM chunks c JOIN vectors v ON v.chunk_id = c.id
               ${onlyTarget ? 'WHERE c.doc = ?' : ''} ORDER BY c.id`;
  const stmt = store.db.prepare(sql);
  return (onlyTarget ? stmt.all(onlyTarget) : stmt.all()) as unknown as ChunkRow[];
}

function chunkRow(store: Store, doc: string, chapterFile: string, kind: string, ord: number) {
  return store.db
    .prepare(
      'SELECT id, title, breadcrumb, summary, text FROM chunks WHERE doc = ? AND chapter_file = ? AND kind = ? AND ord = ?',
    )
    .get(doc, chapterFile, kind, ord) as
    | {
        id: number;
        title: string | null;
        breadcrumb: string | null;
        summary: string | null;
        text: string;
      }
    | undefined;
}

async function doExport(args: Args): Promise<number> {
  const out = String(args.out || '');
  if (!out) {
    log('export needs --out <file.kqvpack>');
    return 2;
  }
  const quant = String(args.quant || 'int8');
  if (quant !== 'int8' && quant !== 'float32') {
    log(`--quant must be int8|float32 (got ${quant})`);
    return 2;
  }
  const idx = await resolveIndex(args);
  if (!idx) return 2;
  const { config, dbPath } = idx;
  const store = openStore(dbPath, { readOnly: true, tokenizer: config.index['fts-tokenizer'] });
  try {
    const pins = store.embeddingPins();
    if (!pins.dim) {
      log(
        'index has no pinned embedding dimension — nothing to export (built with adapter: none?)',
      );
      return 2;
    }
    const rows = vectoredRows(store, args.target ? String(args.target) : null);
    const vectors = store.loadVectors();
    const keys = new Map<number, string>();
    for (const r of rows) keys.set(r.id, keyOf(store, r));
    const res = writePackFile(out, rows, vectors, keys, {
      quant,
      model: pins.model,
      dim: pins.dim,
      corpus: corpusBlock(config),
    });
    log(
      `exported ${res.manifest.count} vector(s) model=${pins.model} dim=${pins.dim} quant=${quant} -> ${out} (${(res.bytes / 1048576).toFixed(1)} MB, skipped ${res.skipped})`,
    );
    if (args.json)
      process.stdout.write(
        `${JSON.stringify({ ok: true, out, quant, bytes: res.bytes, count: res.manifest.count, skipped: res.skipped, model: pins.model, dim: pins.dim }, null, 1)}\n`,
      );
    return 0;
  } finally {
    store.close();
  }
}

// Computes the exact match set. dryRun=true is the verify path (no writes); false writes
// payload + mapping + embedded_at inside one transaction.
function runImport(
  store: Store,
  packPath: string,
  force: boolean,
  dryRun: boolean,
): Record<string, any> {
  const fd = openSync(packPath, 'r');
  try {
    const { manifest, payloadOffset } = readPackHeader(fd);
    const pins = store.embeddingPins();
    const modelClash = !!pins.model && !!manifest.model && pins.model !== manifest.model;
    const dimClash = !!pins.dim && pins.dim !== manifest.dim;
    if ((modelClash || dimClash) && !force) {
      return {
        ok: false,
        refused: true,
        reason: `pack is ${manifest.model}/${manifest.dim} but the index is pinned to ${pins.model}/${pins.dim} — pass --force to replace`,
      };
    }
    const mismatchedRecipe =
      !!manifest.corpus &&
      manifest.corpus['embed-text-recipe-version'] !== EMBED_TEXT_RECIPE_VERSION;
    const mismatchedChunker =
      !!manifest.corpus &&
      ((manifest.corpus['max-chunk-chars'] >= 0 &&
        manifest.corpus['max-chunk-chars'] !== currentChunker.maxChars) ||
        (manifest.corpus['chunk-overlap'] >= 0 &&
          manifest.corpus['chunk-overlap'] !== currentChunker.overlap));
    let applied = 0;
    let absent = 0; // no such chunk in this index (the doc is not here)
    let changed = 0; // chunk exists but its embed input moved since export
    const writes: Array<{ id: number; key: string; vec: Float32Array }> = [];
    for (const entry of manifest.entries) {
      const row = chunkRow(store, entry.doc, entry.chapter_file, entry.kind, entry.ord);
      if (!row) {
        absent += 1;
        continue;
      }
      const key = keyOf(store, row);
      if (key !== entry.embed_key) {
        changed += 1;
        continue;
      }
      applied += 1;
      if (!dryRun)
        writes.push({
          id: row.id,
          key,
          vec: readBlock(fd, payloadOffset, entry, manifest.dim, manifest.quant),
        });
    }
    if (!dryRun && writes.length) {
      store.transaction(() => {
        for (const w of writes) {
          store.putEmbedCache(w.key, w.vec, manifest.model);
          store.linkVector(w.id, w.key, manifest.dim);
        }
        if (pins.model !== manifest.model || pins.dim !== manifest.dim)
          store.setEmbeddingPins(manifest.model, manifest.dim);
      });
    }
    return {
      ok: true,
      model: manifest.model,
      dim: manifest.dim,
      quant: manifest.quant,
      packCount: manifest.count,
      applied,
      absent,
      changed,
      mismatchedRecipe,
      mismatchedChunker,
      dryRun,
    };
  } finally {
    closeSync(fd);
  }
}

async function doImport(args: Args): Promise<number> {
  const packPath = String(args.pack || '');
  if (!packPath) {
    log('import needs --pack <file.kqvpack>');
    return 2;
  }
  const idx = await resolveIndex(args);
  if (!idx) return 2;
  const { config, dbPath } = idx;
  currentChunker = chunkerFromConfig(config);
  const store = openStore(dbPath, { tokenizer: config.index['fts-tokenizer'] });
  try {
    const dry = runImport(store, packPath, !!args.force, true);
    if (dry.refused) {
      log(dry.reason);
      if (args.json) process.stdout.write(`${JSON.stringify(dry, null, 1)}\n`);
      return 3;
    }
    const done = runImport(store, packPath, !!args.force, false);
    const pending = store.db
      .prepare('SELECT COUNT(*) AS n FROM chunks WHERE embedded_at IS NULL')
      .get() as { n: number };
    log(
      `imported ${done.applied}/${done.packCount} vector(s) model=${done.model} dim=${done.dim} quant=${done.quant}` +
        ` | absent ${done.absent} (doc not in this index), changed ${done.changed} (embed input changed since export)` +
        ` | ${pending.n} chunk(s) still pending — they need a model`,
    );
    if (done.mismatchedRecipe)
      log(
        'warn: pack was built with a different embed-text recipe version — its vectors describe a different string',
      );
    if (done.mismatchedChunker) log('warn: chunker settings differ from the pack — expect misses');
    if (args.json)
      process.stdout.write(`${JSON.stringify({ ...done, pending: pending.n }, null, 1)}\n`);
    return 0;
  } finally {
    store.close();
  }
}

async function doVerify(args: Args): Promise<number> {
  const packPath = String(args.pack || '');
  if (!packPath) {
    log('verify needs --pack <file.kqvpack>');
    return 2;
  }
  const idx = await resolveIndex(args);
  if (!idx) return 2;
  const { config, dbPath } = idx;
  currentChunker = chunkerFromConfig(config);
  const store = openStore(dbPath, { readOnly: true, tokenizer: config.index['fts-tokenizer'] });
  try {
    const dry = runImport(store, packPath, !!args.force, true);
    if (args.json) process.stdout.write(`${JSON.stringify(dry, null, 1)}\n`);
    else if (dry.refused) log(dry.reason);
    else
      log(
        `pack ${dry.packCount} vector(s): would apply ${dry.applied}, absent ${dry.absent}, changed ${dry.changed}`,
      );
    return dry.refused ? 3 : 0;
  } finally {
    store.close();
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv, ['--force', '--json']);
  if (args.help || !args._.length) {
    process.stdout.write(USAGE);
    return args.help ? 0 : 2;
  }
  const [cmd] = args._;
  if (cmd === 'export') return doExport(args);
  if (cmd === 'import') return doImport(args);
  if (cmd === 'verify') return doVerify(args);
  process.stderr.write(USAGE);
  return 2;
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => main());
}
