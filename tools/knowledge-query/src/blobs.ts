// src/blobs.ts — content-addressed blob store (WI1 knowledge-object model, design §2.1).
//
// Storage-layout Decision (plan Phase 1): object bodies share the existing gitignored
// runtime `blobs/` tree with the library registry's raw PDFs, using the SAME sha256
// sharding already on disk — `blobs/<first-2-hex>/<full-64-hex-sha256>` (verified against
// the live tree). Alternatives considered: a separate `blobs/objects/` subtree (rejected —
// two sharding schemes in one tree for no isolation benefit; provenance/evidence and object
// bodies intentionally share one content-addressed store per the roadmap "Framework /
// Platform Reuse" note) and a SQLite BLOB table (rejected — blobs must stay greppable,
// rsync-able and reusable by future evidence channels without going through SQL).
//
// Writes are idempotent: identical content hashes to an identical path that already
// exists, and the file is never rewritten (exists-check short-circuit), so concurrent or
// repeated puts converge on the same bytes. Payloads go down via a unique temp file +
// rename, so a crash can never leave a half-written blob under its final path.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface BlobPutResult {
  /** full 64-hex sha256 of the content (the blob reference) */
  hash: string;
  /** absolute path the content lives under (or already lived under) */
  path: string;
  /** false when an identical blob already existed (no rewrite happened) */
  created: boolean;
}

export function sha256Hex(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export class BlobStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
    mkdirSync(root, { recursive: true });
  }

  /** `blobs/<first-2-hex>/<sha256>` — the shard directory is exactly the 2-hex prefix. */
  pathFor(hash: string): string {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`invalid blob hash: ${hash}`);
    return path.join(this.root, hash.slice(0, 2), hash);
  }

  has(hash: string): boolean {
    return existsSync(this.pathFor(hash));
  }

  put(content: string | Uint8Array): BlobPutResult {
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    const hash = sha256Hex(bytes);
    const target = this.pathFor(hash);
    if (existsSync(target)) return { hash, path: target, created: false };
    mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, target);
    return { hash, path: target, created: true };
  }

  get(hash: string): Buffer | null {
    const p = this.pathFor(hash);
    if (!existsSync(p)) return null;
    return readFileSync(p);
  }

  getText(hash: string): string | null {
    const buf = this.get(hash);
    return buf === null ? null : buf.toString('utf8');
  }
}
