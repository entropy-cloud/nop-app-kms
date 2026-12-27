// src/knowledge-objects.ts — typed KnowledgeObject envelope, persistence, and index
// integration (WI1; contract: docs/design/nop-platform-knowledge-governance-design.md
// §2.1 envelope, §2.3 anchors, §2.4 typed links).
//
// Decisions recorded here (plan Phase 1 Decision items):
//
// 1. Object id derivation — `ko_` + 32-hex sha256 over a canonical identity string
//    `ko-v1|<type>|<title>|<sourcePath>|<producer>|<contentHash>|<bodyHash>`. Alternatives:
//    hashing the full envelope including status/links/anchors was rejected — lifecycle
//    status (WI3) and graph enrichment (links/anchors) would then mint a new object on
//    every transition instead of updating the existing one; full 64-hex was rejected as
//    oversized for a reference key printed in every link target; 16-hex (the repo's
//    sha256Short) was rejected because short change-detection hashes must never become
//    reference keys (DocsGPT lesson recorded in store.ts) — 128 bits is the collision
//    floor we accept for a printed key.
// 2. Table names — knowledge_objects / knowledge_object_links / knowledge_object_anchors
//    (+ knowledge_object_meta), DDL owned by src/tables.ts. Alternatives: per-type tables
//    (rejected — §2.1 mandates one envelope; type is a filtered value) and storing objects
//    only as blobs + a manifest (rejected — WI3/WI8 need indexed link/anchor lookups).
// 3. Blob layout — shared `blobs/<2-hex>/<sha256>` tree, decided in src/blobs.ts.
//
// Honest-envelope rule: a link to a ko id that does not exist (or to the object itself) is
// stored on the object in `unresolvedLinks` and in the links table with resolved=0 — it is
// never silently dropped and never a hard write error; missing links are query results,
// not failures (design §2.4). Malformed input (unknown type/status/link type, unknown
// anchor kind or URI scheme, missing provenance) is still a rejected write.
//
// Chunk-adapter Decision (plan Phase 2, per review note): object text enters the FTS
// projection through the dedicated adapter `objectChunk()` in THIS module, not through
// src/chunk.ts. chunk.ts is the PDF chapter chunker (outline-driven splitting, image
// sub-chunks); an object is one atomic text row, so the chapter-splitting machinery is
// dead weight here. The adapter emits one synthetic doc per object under the target
// `ko/<type>/<id>` — `type` becomes a filter dimension for free via the existing
// whitelisted `org`/`system` filter fields (org='ko', system=<type>), so no chunks schema
// change and no PDF-path behavior change.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BlobStore, sha256Hex } from './blobs.ts';
import {
  resolveObjectAnchors,
  type CodeAnchorResult,
  type NopCodeResolver,
  type ResourcePathResolver,
} from './code-anchor.ts';
import { ensureKnowledgeObjectTables } from './tables.ts';
import type { ChunkInput } from './types.ts';

export const KNOWLEDGE_OBJECT_TYPES = [
  'requirement',
  'design',
  'plan',
  'workitem',
  'test-result',
  'analysis-finding',
  'decision',
  'governance-state',
  // M-K6 check-result channel (src/check-results.ts; contract:
  // docs/design/model-check-ingestion.md) — one object per check-tool result / MC
  // finding, same WI1 envelope.
  'model-check-result',
  // derived-knowledge: one object per knowledge-report-v1 entry (checks/facts/
  // signals/judgments with their `epistemic` class); contract:
  // docs/design/model-check-ingestion.md "knowledge-report ingestion",
  // projection in src/knowledge-report.ts.
  'derived-knowledge',
  // erp-change-impact M2-WI13 (audit E-12 step 2 / K-12): the six families of the
  // analyzed/erp-knowledge/knowledge.json package, cast into the same WI1 envelope
  // by tools/cast-erp-knowledge-objects.mjs. Appended after the existing 11 types
  // so stored ids, order-sensitive fixtures and existing consumers stay untouched.
  'erp-doc',
  'erp-feature',
  'erp-test-case',
  'erp-issue',
  'erp-run',
  'erp-annotation',
] as const;

export const KNOWLEDGE_OBJECT_STATUSES = ['draft', 'accepted', 'superseded', 'deprecated'] as const;

export const TYPED_LINK_TYPES = [
  'derived-from',
  'implements',
  'verifies',
  'supersedes',
  'affects',
  'cites',
  // T4 (requirements-traceability design §5.5): requirement → requirement dependency;
  // the write rules below enforce the direction, target syntax and unresolved reasons.
  'depends-on',
  // erp-change-impact M2-WI13: the closed eight-type link vocabulary of the
  // analyzed/erp-knowledge/knowledge.json package (tools/ingest-knowledge-export.mjs);
  // additive, appended after the original seven types.
  'covers',
  'covered-by',
  'tracks',
  'tracked-by',
  'evidenced-by',
  'evidence-for',
  'annotates',
  'documented-in',
] as const;

export const KNOWLEDGE_ANCHOR_KINDS = [
  'code-symbol',
  'resource-path',
  'biz-method',
  'orm-field',
] as const;

export const KNOWLEDGE_ANCHOR_CONFIDENCE = ['exact', 'heuristic'] as const;

export type ObjectType = (typeof KNOWLEDGE_OBJECT_TYPES)[number];
export type ObjectStatus = (typeof KNOWLEDGE_OBJECT_STATUSES)[number];
export type TypedLinkType = (typeof TYPED_LINK_TYPES)[number];
export type AnchorKind = (typeof KNOWLEDGE_ANCHOR_KINDS)[number];
export type AnchorConfidence = (typeof KNOWLEDGE_ANCHOR_CONFIDENCE)[number];

export interface ObjectProvenance {
  /** where the source artifact lives (path or URI, kept verbatim) */
  sourcePath: string;
  /** sha256 of the source artifact at capture time */
  contentHash: string;
  /** ISO-8601 capture timestamp */
  capturedAt: string;
  /** producer identifier (adapter/service/human role, WI2 fills this in) */
  producer: string;
}

export interface ObjectAnchor {
  kind: AnchorKind;
  /** `nop-code:<symbolId>` | `vfs:<path>` (design §2.3); resolution is WI6/WI7 */
  ref: string;
  /** three-state fingerprint field; absent = fingerprint source not ready (design §2.3) */
  graphFingerprint?: string;
  confidence: AnchorConfidence;
}

export interface ResolvedLink {
  type: TypedLinkType;
  /** a ko id or a well-formed anchor ref (design §2.4) */
  to: string;
  /** optional evidence blob reference (sha256 into the blob store) */
  evidence?: string;
  /** true only when `to` resolved to an existing ko id at write time */
  resolved: boolean;
}

/** An honest-envelope record: the link was kept, but its target could not be resolved. */
export interface UnresolvedLink {
  type: TypedLinkType;
  to: string;
  reason: 'target-not-found' | 'self-link' | 'wrong-target-type';
}

/**
 * T5 (requirements-traceability design §6.1): one unresolved exact-reference token of a
 * `derived-knowledge` object. Object metadata ONLY — persisted in the
 * `knowledge_object_unresolved_refs` table (unique key `(object_id, field, token)`),
 * never part of `canonicalIdentity`, and never accompanied by a link or anchor for the
 * same token (a failed token writes NO link/anchor — the design forbids the fake
 * resolved cites and the resolved=0 + unresolvedLinks entries the addLink path would
 * produce).
 */
export interface UnresolvedRefRecord {
  /** the report field the token came from: subject | derivedFrom | inputs | suggests */
  field: string;
  /** the exact token verbatim (whole-field match, no trim, no case folding) */
  token: string;
  reason: 'not-found' | 'no-accepted-version' | 'logical-key-conflict' | 'wrong-target-type';
  /** logical-key-conflict only: the conflicting candidate ids, UTF-8 sorted */
  candidates?: string[];
}

export interface KnowledgeObjectInput {
  type: ObjectType;
  title: string;
  status: ObjectStatus;
  provenance: ObjectProvenance;
  /** raw body text; stored content-addressed in the blob store */
  body: string;
  anchors?: ObjectAnchor[];
  links?: { type: TypedLinkType; to: string; evidence?: string }[];
  /** requirements-traceability design §2.2(T1): cross-version stable logical key
   *  `<authority>:<key>` declared by the requirement source. Opaque to the store;
   *  NOT part of `canonicalIdentity` (never mints a new ko version); immutable once
   *  set (see the put/attach rules below). */
  logicalKey?: string;
  /** T6 (requirements-traceability design §2.3): requirement acceptance denominator
   *  declared by the `<doc>.acceptance.json` sidecar, read by the requirement producer.
   *  Object metadata ONLY — NOT part of `canonicalIdentity` (never mints a new ko
   *  version); attach-once and immutable via the same rules as `logicalKey`. */
  acceptanceRefs?: AcceptanceRef[];
}

export interface KnowledgeObject extends KnowledgeObjectInput {
  id: string;
  provenance: ObjectProvenance;
  body: string;
  /** sha256 of the body bytes (the blob reference) */
  bodyHash: string;
  anchors: ObjectAnchor[];
  links: ResolvedLink[];
  unresolvedLinks: UnresolvedLink[];
}

// ---- acceptance refs (requirements-traceability design §2.3 T6) ----------------

export const ACCEPTANCE_VERIFICATIONS = ['automated', 'manual'] as const;
export type AcceptanceVerification = (typeof ACCEPTANCE_VERIFICATIONS)[number];

export interface AcceptanceRef {
  ref: string;
  verification: AcceptanceVerification;
}

// ---- validation ---------------------------------------------------------------

const ANCHOR_REF_SCHEME = /^(nop-code|vfs):.+/;

/** A link/anchor target is well-formed when it carries a known scheme prefix. */
export function isWellFormedAnchorRef(ref: string): boolean {
  return typeof ref === 'string' && ANCHOR_REF_SCHEME.test(ref);
}

export function isKoId(ref: string): boolean {
  return typeof ref === 'string' && /^ko_[0-9a-f]{32}$/.test(ref);
}

const utf8RefEncoder = new TextEncoder();

/** UTF-8 byte-order comparison for the unresolved-ref canonical sort (design §6.1:
 *  string comparison is UTF-8 byte order, mirroring knowledge-report.ts's compareUtf8 —
 *  kept local to avoid a runtime import cycle through the projection module). */
function compareUtf8Strings(a: string, b: string): number {
  const ab = utf8RefEncoder.encode(a);
  const bb = utf8RefEncoder.encode(b);
  const n = Math.min(ab.length, bb.length);
  for (let i = 0; i < n; i++) if (ab[i] !== bb[i]) return ab[i] - bb[i];
  return ab.length - bb.length;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`invalid knowledge object: ${field} must be a non-empty string`);
  return value;
}

// ---- logical key (requirements-traceability design §2.2 T1) --------------------
//
// Syntax: split at the FIRST ':' into <authority>:<key>; authority matches
// /^[a-z0-9][a-z0-9._-]{0,63}$/; key is non-empty, ≤ 256 chars, and carries no
// whitespace or control characters. The key is single-valued, opaque, and excluded
// from canonicalIdentity — content identity is untouched, so the same content under a
// different key derives the SAME ko id and key changes surface as the immutable-write
// rules below instead of new object versions.

/** Human-readable syntax contract embedded in every rejection detail (design §2.2(1)). */
export const LOGICAL_KEY_SYNTAX =
  'logicalKey must be <authority>:<key> split at the first ":" — authority matches ' +
  '/^[a-z0-9][a-z0-9._-]{0,63}$/ (lowercase start, then lowercase digits . _ -), key is ' +
  'non-empty, at most 256 characters, and contains no whitespace or control characters';

/** Structured rejection for the logical-key write rules: `field`/`code` travel with the
 *  error so transport faces can surface them without re-parsing messages. */
export class LogicalKeyError extends Error {
  /** 'logical-key-invalid' (syntax) | 'logical-key-immutable' (write conflict) */
  code: 'logical-key-invalid' | 'logical-key-immutable';
  detail: { field: 'logicalKey'; code: 'logical-key-invalid' | 'logical-key-immutable' };

  constructor(code: 'logical-key-invalid' | 'logical-key-immutable', message: string) {
    super(message);
    this.code = code;
    this.detail = { field: 'logicalKey', code };
  }
}

/** Structured rejection for the acceptance-refs write rules, mirroring
 *  `LogicalKeyError`: 'acceptance-refs-immutable' travels with the error so transport
 *  faces and producers can surface it without re-parsing messages. */
export class AcceptanceRefsError extends Error {
  code: 'acceptance-refs-immutable';
  detail: { field: 'acceptanceRefs'; code: 'acceptance-refs-immutable' };

  constructor(message: string) {
    super(message);
    this.code = 'acceptance-refs-immutable';
    this.detail = { field: 'acceptanceRefs', code: 'acceptance-refs-immutable' };
  }
}

/** UTF-8 sort of acceptance refs by `ref` — the persisted canonical order (T6: 去重后按
 *  UTF-8 排序; dedup is the sidecar validator's job, the store sorts for a stable
 *  persisted form and a well-defined immutability comparison). */
export function sortAcceptanceRefs(refs: AcceptanceRef[]): AcceptanceRef[] {
  return [...refs].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}

/** Validate one logical key against the T1 closed syntax; throws LogicalKeyError
 *  ('logical-key-invalid') on any violation. Undefined/absent is "no key", not an error. */
export function validateLogicalKey(logicalKey: string): void {
  const idx = logicalKey.indexOf(':');
  if (idx <= 0)
    throw new LogicalKeyError(
      'logical-key-invalid',
      `invalid logical key '${logicalKey}': no authority separator — ${LOGICAL_KEY_SYNTAX}`,
    );
  const authority = logicalKey.slice(0, idx);
  const key = logicalKey.slice(idx + 1);
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(authority) || key === '' || key.length > 256 ||
      /\s|\p{C}/u.test(key))
    throw new LogicalKeyError(
      'logical-key-invalid',
      `invalid logical key '${logicalKey}': ${LOGICAL_KEY_SYNTAX}`,
    );
}

/** Canonical identity string behind the content-addressed ko id (see header, item 1). */
export function canonicalIdentity(input: KnowledgeObjectInput, bodyHash: string): string {
  return [
    'ko-v1',
    input.type,
    input.title,
    input.provenance.sourcePath,
    input.provenance.producer,
    input.provenance.contentHash,
    bodyHash,
  ].join('|');
}

export function deriveObjectId(input: KnowledgeObjectInput, bodyHash: string): string {
  return `ko_${sha256Hex(canonicalIdentity(input, bodyHash)).slice(0, 32)}`;
}

function validateInput(input: KnowledgeObjectInput): void {
  if (!KNOWLEDGE_OBJECT_TYPES.includes(input.type))
    throw new Error(
      `invalid knowledge object: unknown type '${input.type}' (expected one of ${KNOWLEDGE_OBJECT_TYPES.join(', ')})`,
    );
  if (!KNOWLEDGE_OBJECT_STATUSES.includes(input.status))
    throw new Error(
      `invalid knowledge object: unknown status '${input.status}' (expected one of ${KNOWLEDGE_OBJECT_STATUSES.join(', ')})`,
    );
  requireString(input.title, 'title');
  requireString(input.body, 'body');
  if (input.logicalKey !== undefined) validateLogicalKey(input.logicalKey);
  if (input.acceptanceRefs !== undefined) {
    const refs = input.acceptanceRefs;
    if (!Array.isArray(refs) || refs.length === 0)
      throw new Error(
        'invalid knowledge object: acceptanceRefs must be a non-empty array (empty arrays are rejected per T6)',
      );
    const seen = new Set<string>();
    for (const item of refs) {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        throw new Error('invalid knowledge object: acceptanceRefs entries must be objects');
      const keys = Object.keys(item as unknown as Record<string, unknown>).sort();
      if (keys.length !== 2 || keys[0] !== 'ref' || keys[1] !== 'verification')
        throw new Error(
          "invalid knowledge object: acceptanceRefs entries must have exactly the keys 'ref' and 'verification'",
        );
      if (typeof item.ref !== 'string' || (item.ref as string).trim() === '')
        throw new Error('invalid knowledge object: acceptanceRefs ref must be a non-empty string');
      if (!(ACCEPTANCE_VERIFICATIONS as readonly string[]).includes(item.verification))
        throw new Error(
          `invalid knowledge object: acceptanceRefs verification must be one of ${ACCEPTANCE_VERIFICATIONS.join('|')} (got '${item.verification}')`,
        );
      if (seen.has(item.ref))
        throw new Error(
          `invalid knowledge object: duplicate acceptanceRefs ref '${item.ref}' — the same ref must not repeat`,
        );
      seen.add(item.ref);
    }
  }
  const prov = input.provenance;
  // runtime guard over untrusted input: the static type says provenance is always an
  // object, but callers may pass hand-built payloads that never went through TypeScript
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (!prov || typeof prov !== 'object')
    throw new Error('invalid knowledge object: provenance is required');
  requireString(prov.sourcePath, 'provenance.sourcePath');
  requireString(prov.contentHash, 'provenance.contentHash');
  requireString(prov.capturedAt, 'provenance.capturedAt');
  requireString(prov.producer, 'provenance.producer');
  for (const anchor of input.anchors ?? []) {
    if (!KNOWLEDGE_ANCHOR_KINDS.includes(anchor.kind))
      throw new Error(
        `invalid knowledge object: unknown anchor kind '${anchor.kind}' (expected one of ${KNOWLEDGE_ANCHOR_KINDS.join(', ')})`,
      );
    if (!isWellFormedAnchorRef(anchor.ref))
      throw new Error(
        `invalid knowledge object: anchor ref '${anchor.ref}' must be nop-code:<symbolId> or vfs:<path>`,
      );
    if (!KNOWLEDGE_ANCHOR_CONFIDENCE.includes(anchor.confidence))
      throw new Error(
        `invalid knowledge object: anchor confidence must be exact or heuristic (got '${anchor.confidence}')`,
      );
    if (anchor.graphFingerprint !== undefined && typeof anchor.graphFingerprint !== 'string')
      throw new Error('invalid knowledge object: anchor graphFingerprint must be a string');
  }
  for (const link of input.links ?? []) {
    if (!TYPED_LINK_TYPES.includes(link.type))
      throw new Error(
        `invalid knowledge object: unknown link type '${link.type}' (expected one of ${TYPED_LINK_TYPES.join(', ')})`,
      );
    if (typeof link.to !== 'string' || link.to === '')
      throw new Error('invalid knowledge object: link target must be a non-empty string');
    if (isKoId(link.to)) continue; // existence checked against the table at write time
    // T4: a depends-on target must be a ko_ id — anchor refs and every other syntax are
    // a rejected write, not an honest-envelope unresolved entry.
    if (link.type === 'depends-on')
      throw new Error(
        `invalid knowledge object: depends-on link target '${link.to}' must be a ko_ id ` +
          '(requirement → requirement; anchor refs and other schemes are rejected)',
      );
    if (!isWellFormedAnchorRef(link.to))
      throw new Error(
        `invalid knowledge object: link target '${link.to}' must be a ko_ id or a nop-code:/vfs: anchor ref`,
      );
    if (link.evidence !== undefined && typeof link.evidence !== 'string')
      throw new Error('invalid knowledge object: link evidence must be a sha256 string');
  }
  // T4: depends-on is directional requirement → requirement — a source object of any
  // other type is a rejected write (checked after the per-link syntax above so the
  // more specific target message still wins on doubly invalid input).
  if (input.type !== 'requirement' && (input.links ?? []).some((l) => l.type === 'depends-on'))
    throw new Error(
      `invalid knowledge object: depends-on links are only allowed on requirement objects ` +
        `(source type was '${input.type}')`,
    );
}

/** T4 depends-on unresolved-reason classification over an existing target: self-link,
 *  target-not-found, or the target existing but not being a requirement
 *  (`wrong-target-type`). Returns null when the link resolves. */
function dependsOnUnresolvedReason(
  selfId: string,
  target: string,
  get: (id: string) => KnowledgeObject | null,
): UnresolvedLink['reason'] | null {
  if (target === selfId) return 'self-link';
  if (!get(target)) return 'target-not-found';
  return get(target)!.type === 'requirement' ? null : 'wrong-target-type';
}

// ---- store --------------------------------------------------------------------

interface ObjectRow {
  id: string;
  type: ObjectType;
  title: string;
  status: ObjectStatus;
  provenance: string;
  body_hash: string;
  logical_key: string | null;
  acceptance_refs: string | null;
  anchors: string;
  links: string;
  unresolved_links: string;
}

export interface PutObjectResult {
  object: KnowledgeObject;
  /** false when an object with the identical content-addressed id already existed */
  created: boolean;
}

export interface ObjectListFilter {
  type?: ObjectType;
  status?: ObjectStatus;
  /** objects whose links point at this ko id / anchor ref (resolved or not) */
  linkTarget?: string;
}

export class KnowledgeObjectStore {
  readonly db: DatabaseSync;
  readonly blobs: BlobStore;

  constructor(dbPath: string, blobRoot: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    mkdirSync(blobRoot, { recursive: true });
    this.blobs = new BlobStore(blobRoot);
    this.db = new DatabaseSync(dbPath);
    ensureKnowledgeObjectTables(this.db);
  }

  put(input: KnowledgeObjectInput): PutObjectResult {
    validateInput(input);
    const bodyHash = sha256Hex(input.body);
    const id = deriveObjectId(input, bodyHash);
    const anchors = input.anchors ?? [];
    const resolved: ResolvedLink[] = [];
    const unresolved: UnresolvedLink[] = [];
    for (const link of input.links ?? []) {
      const common = { type: link.type, to: link.to, evidence: link.evidence };
      if (link.type === 'depends-on') {
        const reason = dependsOnUnresolvedReason(id, link.to, (t) => this.get(t));
        if (reason) {
          unresolved.push({ type: link.type, to: link.to, reason });
          resolved.push({ ...common, resolved: false });
          continue;
        }
        resolved.push({ ...common, resolved: true });
        continue;
      }
      if (link.to === id) {
        unresolved.push({ type: link.type, to: link.to, reason: 'self-link' });
        resolved.push({ ...common, resolved: false });
        continue;
      }
      if (isKoId(link.to) && !this.has(link.to)) {
        unresolved.push({ type: link.type, to: link.to, reason: 'target-not-found' });
        resolved.push({ ...common, resolved: false });
        continue;
      }
      resolved.push({ ...common, resolved: true });
    }
    const object: KnowledgeObject = {
      ...input,
      id,
      bodyHash,
      anchors,
      links: resolved,
      unresolvedLinks: unresolved,
    };
    const existing = this.get(id);
    if (existing) {
      // T1 immutable-key rules over an existing content-addressed id: absent-or-equal
      // input is idempotent; stored null + provided input is the ONE attach; stored
      // non-null + different input is a rejected write — never a silent replacement.
      if (input.logicalKey !== undefined) {
        const stored = existing.logicalKey ?? null;
        if (stored === null) {
          this.db
            .prepare('UPDATE knowledge_objects SET logical_key = ? WHERE id = ?')
            .run(input.logicalKey, id);
          existing.logicalKey = input.logicalKey;
        } else if (stored !== input.logicalKey) {
          throw new LogicalKeyError(
            'logical-key-immutable',
            `logical key conflict for ${id}: stored '${stored}' ≠ provided '${input.logicalKey}' — ` +
              'a logical key is immutable; change content or source path to mint a new ko_ version',
          );
        }
      }
      // T6 immutable-attach rules over an existing content-addressed id, mirroring the
      // T1 logical-key rules: absent input is idempotent; stored NULL + provided input
      // is the ONE attach; stored non-empty + a different set is a rejected write —
      // never a silent replacement. Comparison is over the UTF-8-sorted canonical form.
      if (input.acceptanceRefs !== undefined) {
        const storedRefs = existing.acceptanceRefs ?? [];
        const incoming = sortAcceptanceRefs(input.acceptanceRefs);
        if (storedRefs.length === 0) {
          const json = JSON.stringify(incoming);
          this.db
            .prepare('UPDATE knowledge_objects SET acceptance_refs = ? WHERE id = ?')
            .run(json, id);
          existing.acceptanceRefs = incoming;
        } else if (JSON.stringify(sortAcceptanceRefs(storedRefs)) !== JSON.stringify(incoming)) {
          throw new AcceptanceRefsError(
            `acceptance refs conflict for ${id}: stored set ≠ provided set — acceptanceRefs is ` +
              'attach-once and immutable; change content or source path to mint a new ko_ version',
          );
        }
      }
      return { object: existing, created: false };
    }
    const blob = this.blobs.put(input.body);
    if (blob.hash !== bodyHash) throw new Error(`blob store hash mismatch for ${id}`);
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO knowledge_objects(id, type, title, status, provenance, body_hash,
             logical_key, acceptance_refs, anchors, links, unresolved_links, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          input.type,
          input.title,
          input.status,
          JSON.stringify(input.provenance),
          bodyHash,
          input.logicalKey ?? null,
          input.acceptanceRefs !== undefined
            ? JSON.stringify(sortAcceptanceRefs(input.acceptanceRefs))
            : null,
          JSON.stringify(anchors),
          JSON.stringify(resolved),
          JSON.stringify(unresolved),
          Date.now(),
        );
      const linkStmt = this.db.prepare(
        'INSERT INTO knowledge_object_links(from_id, link_type, to_ref, resolved, evidence_hash) VALUES (?,?,?,?,?)',
      );
      for (const link of resolved)
        linkStmt.run(id, link.type, link.to, link.resolved ? 1 : 0, link.evidence ?? null);
      const anchorStmt = this.db.prepare(
        'INSERT INTO knowledge_object_anchors(object_id, kind, ref, graph_fingerprint, confidence) VALUES (?,?,?,?,?)',
      );
      for (const anchor of anchors)
        anchorStmt.run(
          id,
          anchor.kind,
          anchor.ref,
          anchor.graphFingerprint ?? null,
          anchor.confidence,
        );
      this.db.exec('COMMIT');
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* keep the original error */
      }
      throw e;
    }
    return { object, created: true };
  }

  has(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM knowledge_objects WHERE id = ?').get(id) != null;
  }

  get(id: string): KnowledgeObject | null {
    const row = this.db
      .prepare('SELECT * FROM knowledge_objects WHERE id = ?')
      .get(id) as unknown as ObjectRow | undefined;
    if (!row) return null;
    return rowToObject(row, this.blobs);
  }

  list(filter: ObjectListFilter = {}): KnowledgeObject[] {
    if (filter.linkTarget !== undefined) {
      requireString(filter.linkTarget, 'filter.linkTarget');
      const rows = this.db
        .prepare(
          `SELECT o.* FROM knowledge_objects o
           JOIN knowledge_object_links l ON l.from_id = o.id
           WHERE l.to_ref = ? ORDER BY o.id`,
        )
        .all(filter.linkTarget) as unknown as ObjectRow[];
      const seen = new Set<string>();
      const out: KnowledgeObject[] = [];
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        out.push(rowToObject(row, this.blobs));
      }
      return out;
    }
    const where: string[] = [];
    const params: string[] = [];
    if (filter.type !== undefined) {
      where.push('type = ?');
      params.push(filter.type);
    }
    if (filter.status !== undefined) {
      where.push('status = ?');
      params.push(filter.status);
    }
    const sql = `SELECT * FROM knowledge_objects${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id`;
    return (this.db.prepare(sql).all(...params) as unknown as ObjectRow[]).map((row) =>
      rowToObject(row, this.blobs),
    );
  }

  /** WI8 reverse-anchor lookup (strictly-additive read accessor per the WI8 plan's File
   *  Overlap Declaration): objects that carry a stored anchor with exactly this ref —
   *  the anchor-side sibling of the `linkTarget` filter, which only sees typed links.
   *  Read-only; anchors are never created or rewritten here. */
  listByAnchorRef(ref: string): KnowledgeObject[] {
    requireString(ref, 'ref');
    const rows = this.db
      .prepare(
        `SELECT o.* FROM knowledge_objects o
         JOIN knowledge_object_anchors a ON a.object_id = o.id
         WHERE a.ref = ? ORDER BY o.id`,
      )
      .all(ref) as unknown as ObjectRow[];
    const seen = new Set<string>();
    const out: KnowledgeObject[] = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(rowToObject(row, this.blobs));
    }
    return out;
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM knowledge_objects').get() as { n: number })
      .n;
  }

  /** Lifecycle status update (WI3): flips the stored status column only — the row is
   *  retained unchanged apart from `status` (superseded objects are never deleted or
   *  rewritten). Status is excluded from `canonicalIdentity` (header item 1) precisely
   *  so this update does not mint a new object id. */
  setStatus(id: string, status: ObjectStatus): ObjectStatus {
    if (!KNOWLEDGE_OBJECT_STATUSES.includes(status))
      throw new Error(
        `invalid knowledge object status: '${status}' (expected one of ${KNOWLEDGE_OBJECT_STATUSES.join(', ')})`,
      );
    if (!this.has(id)) throw new Error(`knowledge object not found: ${id}`);
    this.db.prepare('UPDATE knowledge_objects SET status = ? WHERE id = ?').run(status, id);
    return status;
  }

  /** Typed-link write path (WI3 supersedes back-links): attaches one link to an object
   *  that was written earlier — `put()` short-circuits on an existing content-addressed
   *  id and cannot attach a link post-write. Same resolution rules as `put()`: a
   *  self-link or a ko target that does not exist is stored honestly with
   *  `resolved=false` (links table row `resolved=0` + `unresolvedLinks` entry), never a
   *  hard error. Re-adding an identical (type, to, evidence) link is a no-op returning
   *  `created=false` (idempotent back-link writes). */
  addLink(
    fromId: string,
    link: { type: TypedLinkType; to: string; evidence?: string },
  ): { link: ResolvedLink; created: boolean } {
    if (!TYPED_LINK_TYPES.includes(link.type))
      throw new Error(
        `invalid knowledge object link: unknown link type '${link.type}' (expected one of ${TYPED_LINK_TYPES.join(', ')})`,
      );
    if (typeof link.to !== 'string' || link.to === '')
      throw new Error('invalid knowledge object link: target must be a non-empty string');
    // T4: depends-on targets must be ko_ ids (anchor refs and other schemes are a
    // rejected write), and the source object must be a requirement.
    if (link.type === 'depends-on' && !isKoId(link.to))
      throw new Error(
        `invalid knowledge object link: depends-on target '${link.to}' must be a ko_ id ` +
          '(requirement → requirement; anchor refs and other schemes are rejected)',
      );
    if (!isKoId(link.to) && !isWellFormedAnchorRef(link.to))
      throw new Error(
        `invalid knowledge object link: target '${link.to}' must be a ko_ id or a nop-code:/vfs: anchor ref`,
      );
    const obj = this.get(fromId);
    if (!obj) throw new Error(`knowledge object not found: ${fromId}`);
    if (link.type === 'depends-on' && obj.type !== 'requirement')
      throw new Error(
        `invalid knowledge object link: depends-on links are only allowed on requirement ` +
          `objects (source ${obj.id} is a ${obj.type})`,
      );
    const existing = obj.links.find(
      (l) =>
        l.type === link.type &&
        l.to === link.to &&
        (l.evidence ?? undefined) === (link.evidence ?? undefined),
    );
    if (existing) return { link: existing, created: false };
    let resolved: ResolvedLink;
    if (link.type === 'depends-on') {
      const reason = dependsOnUnresolvedReason(obj.id, link.to, (t) => this.get(t));
      if (reason) {
        resolved = { type: link.type, to: link.to, evidence: link.evidence, resolved: false };
        obj.unresolvedLinks.push({ type: link.type, to: link.to, reason });
      } else {
        resolved = { type: link.type, to: link.to, evidence: link.evidence, resolved: true };
      }
    } else if (link.to === obj.id) {
      resolved = { type: link.type, to: link.to, evidence: link.evidence, resolved: false };
      obj.unresolvedLinks.push({ type: link.type, to: link.to, reason: 'self-link' });
    } else if (isKoId(link.to) && !this.has(link.to)) {
      resolved = { type: link.type, to: link.to, evidence: link.evidence, resolved: false };
      obj.unresolvedLinks.push({ type: link.type, to: link.to, reason: 'target-not-found' });
    } else {
      resolved = { type: link.type, to: link.to, evidence: link.evidence, resolved: true };
    }
    obj.links.push(resolved);
    this.db
      .prepare('UPDATE knowledge_objects SET links = ?, unresolved_links = ? WHERE id = ?')
      .run(JSON.stringify(obj.links), JSON.stringify(obj.unresolvedLinks), obj.id);
    this.db
      .prepare(
        'INSERT INTO knowledge_object_links(from_id, link_type, to_ref, resolved, evidence_hash) VALUES (?,?,?,?,?)',
      )
      .run(
        obj.id,
        resolved.type,
        resolved.to,
        resolved.resolved ? 1 : 0,
        resolved.evidence ?? null,
      );
    return { link: resolved, created: true };
  }

  /** Anchor write path (WI7, declared in the WI7 plan's File Overlap Declaration as the
   *  strictly-additive sibling of `addLink`): attaches one anchor to an object that was
   *  written earlier. Needed because `put()` short-circuits on an existing
   *  content-addressed id WITHOUT enriching it — `canonicalIdentity` (header item 1)
   *  deliberately hashes type/title/provenance/body only, never anchors or links, so
   *  re-capture of an already-stored object returns the old row and graph enrichment
   *  must go through an explicit post-write path instead of re-`put()`. Validation and
   *  idempotence mirror `addLink`: unknown kind / malformed ref / unknown confidence is
   *  a rejected write; re-adding an identical (kind, ref, graphFingerprint, confidence)
   *  anchor is a no-op returning `created=false`. */
  addAnchor(id: string, anchor: ObjectAnchor): { anchor: ObjectAnchor; created: boolean } {
    if (!KNOWLEDGE_ANCHOR_KINDS.includes(anchor.kind))
      throw new Error(
        `invalid knowledge object anchor: unknown anchor kind '${anchor.kind}' (expected one of ${KNOWLEDGE_ANCHOR_KINDS.join(', ')})`,
      );
    if (!isWellFormedAnchorRef(anchor.ref))
      throw new Error(
        `invalid knowledge object anchor: ref '${anchor.ref}' must be nop-code:<symbolId> or vfs:<path>`,
      );
    if (!KNOWLEDGE_ANCHOR_CONFIDENCE.includes(anchor.confidence))
      throw new Error(
        `invalid knowledge object anchor: confidence must be exact or heuristic (got '${anchor.confidence}')`,
      );
    if (anchor.graphFingerprint !== undefined && typeof anchor.graphFingerprint !== 'string')
      throw new Error('invalid knowledge object anchor: graphFingerprint must be a string');
    const obj = this.get(id);
    if (!obj) throw new Error(`knowledge object not found: ${id}`);
    const existing = obj.anchors.find(
      (a) =>
        a.kind === anchor.kind &&
        a.ref === anchor.ref &&
        a.confidence === anchor.confidence &&
        (a.graphFingerprint ?? undefined) === (anchor.graphFingerprint ?? undefined),
    );
    if (existing) return { anchor: existing, created: false };
    obj.anchors.push(anchor);
    this.db
      .prepare('UPDATE knowledge_objects SET anchors = ? WHERE id = ?')
      .run(JSON.stringify(obj.anchors), obj.id);
    this.db
      .prepare(
        'INSERT INTO knowledge_object_anchors(object_id, kind, ref, graph_fingerprint, confidence) VALUES (?,?,?,?,?)',
      )
      .run(obj.id, anchor.kind, anchor.ref, anchor.graphFingerprint ?? null, anchor.confidence);
    return { anchor, created: true };
  }

  /** WI6 anchor resolution (design §2.3/§3): resolves this object's stored anchors
   *  through code-anchor.ts. Without an injected resolver the result is degraded
   *  absent-mode; unresolved anchors surface in `CodeAnchorResult.unresolved` (the
   *  existing UnresolvedEvidence channel). Delegation only — no resolution logic here. */
  resolveAnchors(
    id: string,
    opts: {
      resolver?: NopCodeResolver | null;
      resourcePathResolver?: ResourcePathResolver | null;
    } = {},
  ): Promise<CodeAnchorResult> {
    return resolveObjectAnchors(id, {
      objectStore: this,
      resolver: opts.resolver ?? null,
      resourcePathResolver: opts.resourcePathResolver ?? null,
    });
  }

  close(): void {
    this.db.close();
  }

  /** T5 unresolved-reference write path (requirements-traceability design §6.1): the
   *  attached-metadata path over `knowledge_object_unresolved_refs` — the incoming set
   *  REPLACES the object's stored rows (delete-all + insert in one transaction), so a
   *  re-derivation clears stale rows when a late-arriving target resolves a token.
   *  Dedup is by the unique key `(object_id, field, token)`; persisted order is the
   *  `(field, token, reason)` UTF-8 sort; never part of `canonicalIdentity`. */
  replaceUnresolvedRefs(objectId: string, refs: UnresolvedRefRecord[]): void {
    const obj = this.get(objectId);
    if (!obj) throw new Error(`knowledge object not found: ${objectId}`);
    const byKey = new Map<string, UnresolvedRefRecord>();
    for (const ref of refs) {
      const key = `${ref.field}\u0000${ref.token}`;
      byKey.set(key, ref);
    }
    const sorted = [...byKey.values()].sort(
      (a, b) =>
        compareUtf8Strings(a.field, b.field) ||
        compareUtf8Strings(a.token, b.token) ||
        compareUtf8Strings(a.reason, b.reason),
    );
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('DELETE FROM knowledge_object_unresolved_refs WHERE object_id = ?')
        .run(objectId);
      const stmt = this.db.prepare(
        'INSERT INTO knowledge_object_unresolved_refs(object_id, field, token, reason, candidates) VALUES (?,?,?,?,?)',
      );
      for (const ref of sorted)
        stmt.run(
          objectId,
          ref.field,
          ref.token,
          ref.reason,
          ref.candidates !== undefined ? JSON.stringify(ref.candidates) : null,
        );
      this.db.exec('COMMIT');
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* keep the original error */
      }
      throw e;
    }
  }

  /** T5 unresolved-reference read path: the object's stored rows in the canonical
   *  `(field, token, reason)` UTF-8 sort (sorted here, not by SQLite collation, so the
   *  order is the design's byte order regardless of database settings). `[]` when the
   *  object has no unresolved refs — absence is never faked with placeholder rows. */
  getUnresolvedRefs(objectId: string): UnresolvedRefRecord[] {
    const rows = this.db
      .prepare(
        'SELECT field, token, reason, candidates FROM knowledge_object_unresolved_refs WHERE object_id = ?',
      )
      .all(objectId) as unknown as { field: string; token: string; reason: string; candidates: string | null }[];
    return rows
      .map((row) => ({
        field: row.field,
        token: row.token,
        reason: row.reason as UnresolvedRefRecord['reason'],
        ...(row.candidates != null ? { candidates: JSON.parse(row.candidates) as string[] } : {}),
      }))
      .sort(
        (a, b) =>
          compareUtf8Strings(a.field, b.field) ||
          compareUtf8Strings(a.token, b.token) ||
          compareUtf8Strings(a.reason, b.reason),
      );
  }

  /** T1 attach accessor (requirements-traceability design §2.2(2)): sets the logical key
   *  of an existing object EXACTLY once — an object whose stored key is null accepts the
   *  attach (created=true); re-attaching the same key is a no-op (created=false); a
   *  different key on a keyed object, an invalid key, or an unknown id is a rejected
   *  write. Never silently replaces a stored key. */
  attachLogicalKey(id: string, logicalKey: string): { logicalKey: string; created: boolean } {
    validateLogicalKey(logicalKey);
    const obj = this.get(id);
    if (!obj) throw new Error(`knowledge object not found: ${id}`);
    const stored = obj.logicalKey ?? null;
    if (stored === logicalKey) return { logicalKey, created: false };
    if (stored !== null)
      throw new LogicalKeyError(
        'logical-key-immutable',
        `logical key conflict for ${id}: stored '${stored}' ≠ attaching '${logicalKey}' — ` +
          'a logical key is immutable; change content or source path to mint a new ko_ version',
      );
    this.db
      .prepare('UPDATE knowledge_objects SET logical_key = ? WHERE id = ?')
      .run(logicalKey, id);
    return { logicalKey, created: true };
  }

  /** T6 attach accessor (requirements-traceability design §2.3): attaches the acceptance
   *  refs of an existing object EXACTLY once — an object with no stored refs accepts the
   *  attach (created=true); re-attaching the identical set is a no-op (created=false); a
   *  different set on a refs-carrying object, an invalid set, or an unknown id is a
   *  rejected write. Never silently replaces stored refs. Validation reuses the exact
   *  closed-set checks of `validateInput`. */
  attachAcceptanceRefs(
    id: string,
    acceptanceRefs: AcceptanceRef[],
  ): { acceptanceRefs: AcceptanceRef[]; created: boolean } {
    const incoming = sortAcceptanceRefs(acceptanceRefs);
    validateInput({
      type: 'requirement',
      title: 'probe',
      status: 'draft',
      provenance: {
        sourcePath: 'probe',
        contentHash: 'probe',
        capturedAt: 'probe',
        producer: 'probe',
      },
      body: 'probe',
      acceptanceRefs: incoming,
    });
    const obj = this.get(id);
    if (!obj) throw new Error(`knowledge object not found: ${id}`);
    const stored = obj.acceptanceRefs ?? [];
    if (JSON.stringify(sortAcceptanceRefs(stored)) === JSON.stringify(incoming))
      return { acceptanceRefs: stored, created: false };
    if (stored.length > 0)
      throw new AcceptanceRefsError(
        `acceptance refs conflict for ${id}: stored set ≠ attaching set — acceptanceRefs is ` +
          'attach-once and immutable; change content or source path to mint a new ko_ version',
      );
    this.db
      .prepare('UPDATE knowledge_objects SET acceptance_refs = ? WHERE id = ?')
      .run(JSON.stringify(incoming), id);
    return { acceptanceRefs: incoming, created: true };
  }
}

function rowToObject(row: ObjectRow, blobs: BlobStore): KnowledgeObject {
  const body = blobs.getText(row.body_hash);
  if (body === null)
    throw new Error(`knowledge object ${row.id}: body blob ${row.body_hash} is missing`);
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    status: row.status,
    provenance: JSON.parse(row.provenance),
    body,
    bodyHash: row.body_hash,
    ...(row.logical_key != null ? { logicalKey: row.logical_key } : {}),
    ...(row.acceptance_refs != null
      ? { acceptanceRefs: JSON.parse(row.acceptance_refs) as AcceptanceRef[] }
      : {}),
    anchors: JSON.parse(row.anchors),
    links: JSON.parse(row.links),
    unresolvedLinks: JSON.parse(row.unresolved_links),
  };
}

// ---- index integration (Phase 2) ----------------------------------------------

/** Logical FTS doc target for one object: `ko/<type>/<id>` encodes `type` as a filter
 *  dimension via the existing org/system filter fields. Pure function, also used by
 *  callers that need the target for dropDoc-style maintenance. */
export function objectDocTarget(obj: Pick<KnowledgeObject, 'type' | 'id'>): string {
  return `ko/${obj.type}/${obj.id}`;
}

/** Chunk-adapter Decision (see header): one object = one synthetic text chunk. Title and
 *  body text are concatenated so both are FTS-searchable; type/status/producer ride in
 *  keywords and breadcrumb for filtering and rerank context. */
export function objectChunk(obj: KnowledgeObject): ChunkInput {
  return {
    chapterFile: `${obj.id}.ko.md`,
    kind: 'text',
    ord: 0,
    title: obj.title,
    summary: `knowledge object ${obj.type} (${obj.status}) from ${obj.provenance.sourcePath}`,
    keywords: [obj.type, obj.status, obj.provenance.producer],
    pages: [],
    breadcrumb: ['ko', obj.type, obj.id],
    text: `${obj.title}\n\n${obj.body}`,
  };
}

/** Minimal index surface the adapter needs — the concrete Store satisfies it; kept as a
 *  structural type so the adapter stays usable against any StorePort implementation. */
export interface ObjectIndexSink {
  upsertDoc(args: { target: string; docClass: string | null; chunks: ChunkInput[] }): unknown;
}

/** Push object text into the existing FTS index build (upsertDoc + rebuildFts path).
 *  Re-running with the same object is a hash-based no-op; the PDF rebuild path is
 *  untouched (objects only appear when a caller indexes them explicitly). */
export function indexObject(store: ObjectIndexSink, obj: KnowledgeObject): void {
  store.upsertDoc({
    target: objectDocTarget(obj),
    docClass: 'ko',
    chunks: [objectChunk(obj)],
  });
}
