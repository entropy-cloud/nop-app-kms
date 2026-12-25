// src/knowledge-store.ts — WI14 KnowledgeStore seam (design §6 存储 seam,
// docs/design/nop-platform-knowledge-governance-design.md; plan
// docs/plans/nop-platform-knowledge-governance/2026-12-18-wi14-knowledge-store-seam-plan.md).
//
// `KnowledgeStore` is the coarse-grained, language-neutral contract over the
// knowledge-object domain, derived from the LIVE consumed surface of
// `KnowledgeObjectStore` (grep over governance.ts, governance-cli.ts,
// governance-feed.ts, governance-report.ts, traceability.ts, producers.ts,
// ingest-lifecycle.ts, code-anchor.ts, http.ts), organized under the design's coarse
// verbs:
//   get   — get / has
//   put   — put / setStatus / addLink / addAnchor
//   query — list / listByAnchorRef
//   graph — resolveAnchors
//   lifecycle — close
// plus the shared `blobs` handle: traceability.ts's evidence-backed link path reads
// `store.blobs.put(...)` (live-surface-wins fallback recorded in the plan), so the
// blob channel is part of the contract. `count()` is deliberately EXCLUDED — it has
// no external consumer (live grep: zero call sites outside knowledge-objects.ts
// itself) and stays a concrete-class accessor, outside this interface contract.
//
// `KnowledgeObjectStore` is the only implementation today; it satisfies this
// interface structurally with ZERO method-body changes (compile-time assertion in
// tests/knowledge-store-seam.test.ts, mirroring the WI16 `Store implements StorePort`
// pattern). `openKnowledgeStore` is the single construction point for the
// knowledge-object domain; a future nop-entropy platform-persistence implementation
// is injectable through the factory's explicit-implementation parameter and must
// pass the identical parity suite in tests/knowledge-store-seam.test.ts.
//
// StorePort.db deprecation path (measured, scripts/check-store-seam.mjs live
// inventory 2026-12-18, 95 sites):
//   (a) knowledge-object domain — knowledge-objects.ts itself holds the 17 direct
//       `this.db` sites over knowledge_objects/knowledge_object_links/
//       knowledge_object_anchors; these are exactly what this seam encapsulates —
//       ko-domain consumers never see raw SQL, and the typed surface above is what a
//       platform-persistence implementation reproduces. The 17 sites stay where they
//       are in this slice; migrating them is the successor plan's job, through this
//       seam.
//   (b) chunk-index domain (35 src sites: search.ts, deep.ts,
//       deepsearch/nodes-deterministic.ts, deepsearch/retrieve.ts, http.ts, mcp.ts,
//       wiki.ts, index.ts, backfill-embeddings.ts) STAY on `StorePort.db` in this
//       slice's scope; each migrates to typed `Store` methods or a future domain
//       interface only when its own work item touches that file.
//   (c) out of scope with recorded reasons: deepsearch/jobdb.ts (7 — its own job
//       database, a deepsearch work-item concern), vecpack.ts + tests/vecpack.test.ts
//       (5 — vector-pack export tooling, chunk-index side), and the test-fixture
//       sites (27 in the remaining 8 chunk-index test files + 4 in
//       tests/knowledge-objects.test.ts — fixtures driving stores directly, not
//       consumers of this seam).
// scripts/check-store-seam.mjs + its registered baseline remain the non-regression
// gate; `npm run check:store-seam:update -- --reason "<decision>"` is the only
// sanctioned re-registration.

import type { BlobStore } from './blobs.ts';
import {
  KnowledgeObjectStore,
  type KnowledgeObject,
  type KnowledgeObjectInput,
  type ObjectAnchor,
  type ObjectListFilter,
  type ObjectStatus,
  type PutObjectResult,
  type ResolvedLink,
  type TypedLinkType,
  type UnresolvedRefRecord,
} from './knowledge-objects.ts';
import type {
  CodeAnchorResult,
  NopCodeResolver,
  ResourcePathResolver,
} from './code-anchor.ts';

export interface KnowledgeStore {
  /** shared content-addressed blob channel (live consumed by traceability.ts) */
  readonly blobs: BlobStore;

  // ---- get ----
  get(id: string): KnowledgeObject | null;
  has(id: string): boolean;

  // ---- put ----
  put(input: KnowledgeObjectInput): PutObjectResult;
  setStatus(id: string, status: ObjectStatus): ObjectStatus;
  addLink(
    fromId: string,
    link: { type: TypedLinkType; to: string; evidence?: string },
  ): { link: ResolvedLink; created: boolean };
  addAnchor(id: string, anchor: ObjectAnchor): { anchor: ObjectAnchor; created: boolean };
  /** T1 logical-key attach (requirements-traceability design §2.2(2)): set-once accessor. */
  attachLogicalKey(id: string, logicalKey: string): { logicalKey: string; created: boolean };

  /** T5 unresolved-reference paths (requirements-traceability design §6.1): the
   *  attached-metadata channel of `derived-knowledge` objects over the
   *  `knowledge_object_unresolved_refs` table — replace-write + sorted read. */
  replaceUnresolvedRefs(objectId: string, refs: UnresolvedRefRecord[]): void;
  getUnresolvedRefs(objectId: string): UnresolvedRefRecord[];

  // ---- query ----
  list(filter?: ObjectListFilter): KnowledgeObject[];
  listByAnchorRef(ref: string): KnowledgeObject[];

  // ---- graph ----
  resolveAnchors(
    id: string,
    opts?: {
      resolver?: NopCodeResolver | null;
      resourcePathResolver?: ResourcePathResolver | null;
    },
  ): Promise<CodeAnchorResult>;

  // ---- lifecycle ----
  close(): void;
}

/** Explicit-implementation parameter of {@link openKnowledgeStore}: a future backend
 *  builds its own store over the same (dbPath, blobRoot) arguments. */
export type KnowledgeStoreImplFactory = (dbPath: string, blobRoot: string) => KnowledgeStore;

/** Single construction point for the knowledge-object domain (design §6): defaults to
 *  the SQLite `KnowledgeObjectStore`; an explicit implementation factory injects a
 *  future platform-persistence backend without touching any consumer. */
export function openKnowledgeStore(
  dbPath: string,
  blobRoot: string,
  impl?: KnowledgeStoreImplFactory,
): KnowledgeStore {
  if (impl) return impl(dbPath, blobRoot);
  return new KnowledgeObjectStore(dbPath, blobRoot);
}
