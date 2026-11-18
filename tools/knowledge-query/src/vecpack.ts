// src/vecpack.ts — portable vector pack: the one index input a deployment machine cannot
// recompute. Everything else in the index (chunks, FTS5 trigram index, doc freshness) is
// derived from analyzed/ and rebuilds in seconds; embeddings need a model that may not
// exist there. So the embeddings travel as a single file instead.
//
// File layout (little-endian throughout):
//   magic     "KQVPK01\n"                       8 bytes
//   mlen      uint32                             4 bytes
//   manifest  UTF-8 JSON                         mlen bytes
//   payload   concatenated vector blocks         rest
// A block is `quant` bytes wide:
//   int8      int8[dim] + float32 scale          dim + 4 bytes
//   float32   float32[dim]                       dim * 4 bytes
// The manifest carries one entry per chunk with the byte offset/length of its block, so an
// importer streams the file and never holds the corpus in memory.
//
// Identity and validity (what makes reuse safe rather than merely optimistic):
//   model + dim  — vectors from two models are not comparable even at equal dimension
//   embed_key    — sha256 of the EMBED INPUT (title + breadcrumb + summary + text[:2000]),
//                  NOT chunks.text_hash: two chapters with identical bodies but different
//                  titles are different embeddings, so the key must cover what was embedded
//   business key — (doc, chapter_file, kind, ord) locates the chunk row; the embed_key of
//                  that row must match, otherwise the block is skipped, never guessed
// A chunker change or an edited chapter moves the key and the block stops applying — the
// chunk stays honestly pending and needs a model.

import { closeSync, openSync, readSync, writeSync } from 'node:fs';

export const PACK_MAGIC = 'KQVPK01\n';
export const PACK_VERSION = 1;
const INT8_MAX = 127;

// The embed input recipe that produced the packed vectors (src/embed.ts embedTextFor). If
// that function changes, bump this — otherwise a pack looks compatible while its vectors
// describe a different string.
export const EMBED_TEXT_RECIPE = 'title+breadcrumb+summary+text[:2000]';
export const EMBED_TEXT_RECIPE_VERSION = 1;

export type PackQuant = 'int8' | 'float32';

export interface PackEntry {
  doc: string;
  chapter_file: string;
  kind: string;
  ord: number;
  embed_key: string;
  off: number;
  len: number;
}

export interface PackCorpus {
  tokenizer: string;
  'max-chunk-chars': number;
  'chunk-overlap': number;
  'embed-text': string;
  'embed-text-recipe-version': number;
}

export interface PackManifest {
  version: number;
  created_at: string;
  corpus: PackCorpus | null;
  model: string | null;
  dim: number;
  quant: PackQuant;
  key: 'embed-input-sha256';
  count: number;
  entries: PackEntry[];
}

export interface ChunkRow {
  id: number;
  doc: string;
  chapter_file: string;
  kind: string;
  ord: number;
  title: string | null;
  breadcrumb: string | null;
  summary: string | null;
  text: string;
}

// Symmetric per-vector scale: scale = max|x| / 127. Cosine is scale-invariant, so keeping
// the direction to within the quantization step is what matters — measure it against the
// baseline truth queries before trusting it in production.
export function quantizeBlock(vec: Float32Array, quant: PackQuant): Buffer {
  if (quant === 'float32') return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
  let max = 0;
  for (let i = 0; i < vec.length; i++) {
    const a = Math.abs(vec[i]);
    if (a > max) max = a;
  }
  const scale = max > 0 ? max / INT8_MAX : 1;
  const out = Buffer.allocUnsafe(vec.length + 4);
  for (let i = 0; i < vec.length; i++) {
    const q = Math.round(vec[i] / scale);
    out[i] = Math.max(-INT8_MAX - 1, Math.min(INT8_MAX, q));
  }
  out.writeFloatLE(scale, vec.length);
  return out;
}

export function dequantizeBlock(block: Uint8Array, dim: number, quant: PackQuant): Float32Array {
  if (quant === 'float32') return new Float32Array(block.buffer, block.byteOffset, dim);
  const scale = new DataView(block.buffer, block.byteOffset + dim, 4).getFloat32(0, true);
  const out = new Float32Array(dim);
  for (let i = 0; i < dim; i++) {
    // Uint8Array/Buffer indexing is UNSIGNED: an int8 -11 reads back as 245. Reinterpret
    // before scaling, or every negative component comes out 256x too large and the vector's
    // cosine collapses. (The unit test for this is the first one in tests/vecpack.test.ts.)
    const b = block[i];
    out[i] = (b > 127 ? b - 256 : b) * scale;
  }
  return out;
}

export function encodePack(
  head: Omit<PackManifest, 'version' | 'count' | 'entries' | 'key'> & { entries: PackEntry[] },
  payload: Buffer,
): Buffer {
  const manifest: PackManifest = {
    version: PACK_VERSION,
    created_at: head.created_at,
    corpus: head.corpus ?? null,
    model: head.model ?? null,
    dim: head.dim,
    quant: head.quant,
    key: 'embed-input-sha256',
    count: head.entries.length,
    entries: head.entries,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const header = Buffer.allocUnsafe(12);
  header.write(PACK_MAGIC, 0, 'ascii');
  header.writeUInt32LE(manifestBytes.length, 8);
  return Buffer.concat([header, manifestBytes, payload]);
}

function readExact(fd: number, buf: Buffer, position: number, length: number): void {
  let got = 0;
  while (got < length) {
    const n = readSync(fd, buf, got, length - got, position + got);
    if (n <= 0)
      throw new Error(`unexpected end of pack at byte ${position + got} (wanted ${length})`);
    got += n;
  }
}

export function readPackHeader(fd: number): { manifest: PackManifest; payloadOffset: number } {
  const head = Buffer.allocUnsafe(12);
  readExact(fd, head, 0, 12);
  if (head.toString('ascii', 0, 8) !== PACK_MAGIC) {
    throw new Error(`not a vector pack (magic=${JSON.stringify(head.toString('ascii', 0, 8))})`);
  }
  const mlen = head.readUInt32LE(8);
  if (mlen <= 0 || mlen > 64 * 1024 * 1024) throw new Error(`implausible manifest length ${mlen}`);
  const manifestBytes = Buffer.allocUnsafe(mlen);
  readExact(fd, manifestBytes, 12, mlen);
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as PackManifest;
  if (manifest.version !== PACK_VERSION)
    throw new Error(`pack version ${manifest.version} != supported ${PACK_VERSION}`);
  return { manifest, payloadOffset: 12 + mlen };
}

export function readBlock(
  fd: number,
  payloadOffset: number,
  entry: PackEntry,
  dim: number,
  quant: PackQuant,
): Float32Array {
  const buf = Buffer.allocUnsafe(entry.len);
  readExact(fd, buf, payloadOffset + entry.off, entry.len);
  return dequantizeBlock(buf, dim, quant);
}

export interface ExportOptions {
  quant: PackQuant;
  model: string | null;
  dim: number;
  corpus: PackCorpus | null;
}

export interface ExportResult {
  manifest: PackManifest;
  bytes: number;
  skipped: number;
}

// Writes a pack from chunk rows that already have vectors. Rows whose vector is missing or
// at a foreign dimension are skipped and counted, never zero-filled.
export function writePackFile(
  filePath: string,
  rows: ChunkRow[],
  vectors: Map<number, Float32Array>,
  keys: Map<number, string>,
  opts: ExportOptions,
): ExportResult {
  const entries: PackEntry[] = [];
  const blocks: Buffer[] = [];
  let off = 0;
  let skipped = 0;
  for (const row of rows) {
    const vec = vectors.get(row.id);
    const key = keys.get(row.id);
    if (!vec || vec.length !== opts.dim || !key) {
      skipped += 1;
      continue;
    }
    const block = quantizeBlock(vec, opts.quant);
    entries.push({
      doc: row.doc,
      chapter_file: row.chapter_file,
      kind: row.kind,
      ord: row.ord,
      embed_key: key,
      off,
      len: block.length,
    });
    blocks.push(block);
    off += block.length;
  }
  const head = {
    created_at: new Date().toISOString(),
    corpus: opts.corpus,
    model: opts.model,
    dim: opts.dim,
    quant: opts.quant,
    entries,
  };
  const pack = encodePack(head, Buffer.concat(blocks));
  const fd = openSync(filePath, 'w');
  try {
    writeSync(fd, pack);
  } finally {
    closeSync(fd);
  }
  return {
    manifest: {
      version: PACK_VERSION,
      count: entries.length,
      key: 'embed-input-sha256' as const,
      ...head,
    },
    bytes: pack.length,
    skipped,
  };
}
