#!/usr/bin/env node
// cast-erp-knowledge-objects.mjs — erp-change-impact M2-WI13 (audit E-12 step 2 / K-12).
// Read-only cast of analyzed/erp-knowledge/knowledge.json (1553 objects / 3342 typedLinks)
// into packages/kms-search/index-data/knowledge-objects.sqlite via KnowledgeObjectStore.
//
// Contract: docs/architecture/knowledge-query.md §Knowledge Objects (WI1) and
// docs/plans/erp-change-impact/2026-12-27-1320-wi13-knowledge-object-graph-plan.md.
//
// - Taxonomy: family → one of the six additive erp-* ObjectTypes; typedLinks.type →
//   one of the eight additive knowledge-package TypedLinkTypes (link vocabulary pinned by
//   tools/ingest-knowledge-export.mjs:46-49).
// - Identity: canonicalIdentity = type|title|sourcePath|producer|contentHash|bodyHash,
//   so capturedAt is never hashed and the cast is deterministic across re-runs.
// - Links: put() short-circuits on an existing content-addressed id and cannot attach
//   links post-write, so every link is attached through the idempotent addLink() path
//   AFTER all objects are in the store. Zero silent drops: the tool asserts that the
//   number of distinct (from, type, target) links in the package equals the number of
//   links present on the store's cast objects (resolved + unresolved).
// - Honest unresolved: addLink() records a missing/self ko_ target with resolved=0 +
//   unresolvedLinks, never dropping it; the unresolved path is exercised by fixtures
//   in tools/tests/cast-erp-knowledge-objects.test.mjs.
//   A package target id absent from the package is mapped deterministically to the
//   ko_ id that the target's projected object WOULD have had, so addLink's honest
//   `target-not-found` branch handles it (no silent drop, no invalid-target rejection).
// - analyzed/ is strictly read-only; this tool writes only the knowledge-object store
//   (and its blob root), never the disposable chunk index or any analyzed/ package.
//
// Exit codes: 0 clean, 1 verification/structure violation, 2 usage/IO.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  KnowledgeObjectStore,
  KNOWLEDGE_OBJECT_TYPES,
  TYPED_LINK_TYPES,
  deriveObjectId,
} from '../packages/kms-search/src/knowledge-objects.ts';
import { sha256Hex } from '../packages/kms-search/src/blobs.ts';

export const TOOL = { name: 'cast-erp-knowledge-objects', version: '1.0.0' };
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_INPUT = path.join(REPO_ROOT, 'analyzed', 'erp-knowledge', 'knowledge.json');
const DEFAULT_DB = path.join(
  REPO_ROOT,
  'packages',
  'kms-search',
  'index-data',
  'knowledge-objects.sqlite',
);
const DEFAULT_BLOBS = path.join(
  REPO_ROOT,
  'packages',
  'kms-search',
  'index-data',
  'blobs',
);
const PRODUCER = 'erp-knowledge-cast';

export const FAMILY_TO_OBJECT_TYPE = Object.freeze({
  DOC: 'erp-doc',
  FEAT: 'erp-feature',
  TC: 'erp-test-case',
  ISSUE: 'erp-issue',
  RUN: 'erp-run',
  ANN: 'erp-annotation',
});

export const PACKAGE_LINK_TYPES = Object.freeze([
  'covers',
  'covered-by',
  'tracks',
  'tracked-by',
  'evidenced-by',
  'evidence-for',
  'annotates',
  'documented-in',
]);

const sha256 = (s) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
const byteCompare = (a, b) => Buffer.from(a, 'utf8').compare(Buffer.from(b, 'utf8'));

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort(byteCompare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

class UsageError extends Error {}
class VerificationError extends Error {}

function parseArgs(argv) {
  const args = {
    input: DEFAULT_INPUT,
    db: DEFAULT_DB,
    blobs: DEFAULT_BLOBS,
    verifyNavigation: null,
    inputExplicit: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--input') {
      args.input = argv[++i];
      args.inputExplicit = true;
    }
    else if (a === '--db') args.db = argv[++i];
    else if (a === '--blobs') args.blobs = argv[++i];
    else if (a === '--verify-navigation') args.verifyNavigation = argv[++i] ?? 'FIN-VOUCHER-001';
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new UsageError(`unknown argument: ${a}`);
  }
  return args;
}

function assertReadOnlyInput(inputPath) {
  const resolved = path.resolve(inputPath);
  const analyzedDir = path.join(REPO_ROOT, 'analyzed') + path.sep;
  if (resolved.endsWith('.json') && !resolved.startsWith(analyzedDir)) {
    // Custom fixtures outside analyzed/ are allowed (tests use temp dirs); the
    // constraint is only that analyzed/ is never a write target.
  }
}

/** Reject any output path that points into analyzed/ (protected research-only). */
function assertWritableTarget(target, label) {
  const resolved = path.resolve(target);
  const analyzedDir = path.join(REPO_ROOT, 'analyzed') + path.sep;
  if (resolved === path.join(REPO_ROOT, 'analyzed') || resolved.startsWith(analyzedDir)) {
    throw new UsageError(`${label} must not point into analyzed/: ${target}`);
  }
}

export function readKnowledgePackage(inputPath) {
  if (!existsSync(inputPath)) throw new UsageError(`knowledge package not found: ${inputPath}`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(inputPath, 'utf8'));
  } catch (e) {
    throw new UsageError(`unparseable knowledge package ${inputPath}: ${e.message}`);
  }
  if (!parsed || !Array.isArray(parsed.objects))
    throw new VerificationError('knowledge package: objects must be an array');
  return parsed;
}

/** Deterministic projection of one package object into the WI1 KnowledgeObjectInput. */
export function projectObject(obj, pkg) {
  const type = FAMILY_TO_OBJECT_TYPE[obj.family];
  if (!type) throw new VerificationError(`unknown family '${obj.family}' on ${obj.id}`);
  if (!KNOWLEDGE_OBJECT_TYPES.includes(type))
    throw new VerificationError(`object type '${type}' is not registered in KNOWLEDGE_OBJECT_TYPES`);
  const title =
    typeof obj.payload?.title === 'string' && obj.payload.title.trim() !== ''
      ? `${obj.id} :: ${obj.payload.title}`
      : `${obj.family}:${obj.id}`;
  // Body carries the full package envelope minus typedLinks (links are stored through
  // the links table / addLink path, not duplicated into the body as graph edges).
  // Deterministic key-sorted JSON with no timestamps.
  const { typedLinks: _links, ...bodyRecord } = obj;
  const body = canonicalJson(bodyRecord);
  const prov = obj.provenance ?? {};
  const provenance = {
    sourcePath:
      typeof prov.registry === 'string' && prov.registry.trim() !== ''
        ? `${prov.registry}#${obj.id}`
        : `analyzed/erp-knowledge/knowledge.json#${obj.id}`,
    contentHash:
      typeof obj.contentHash === 'string' && obj.contentHash.trim() !== ''
        ? obj.contentHash
        : sha256(body),
    // Identity excludes capturedAt; a fixed content-derived capture marker keeps
    // repeated casts deterministic and free of wall-clock timestamps.
    capturedAt: pkg.sourceCommit
      ? `cast-${pkg.sourceCommit.slice(0, 16)}`
      : `cast-${sha256(body).slice(0, 16)}`,
    producer: `${PRODUCER}/${obj.family.toLowerCase()}`,
  };
  return { type, title, status: 'accepted', provenance, body };
}

function linkKey(from, link) {
  return `${from}\u0000${link.type}\u0000${link.target}`;
}

/** Deterministic ko_ id for a package object (or an absent target id projected under
 *  its package family), reusing the exact KnowledgeObjectStore identity derivation. */
export function derivePackageKoId(obj, pkg) {
  const input = projectObject(obj, pkg);
  return deriveObjectId(input, sha256Hex(input.body));
}

/** Honest resolution of a package target id to a ko_ id: an in-package target maps to
 *  its cast object id; an out-of-package target maps to the deterministic ko_ id of the
 *  same family so addLink() persists it as a resolved=0 `target-not-found` link. */
function resolveTargetKoId(targetId, byId, pkg) {
  if (byId.has(targetId)) return byId.get(targetId);
  const family = typeof targetId === 'string' && targetId.includes('-') ? targetId.split('-')[0] : '';
  const synthetic = {
    id: targetId,
    family: FAMILY_TO_OBJECT_TYPE[family] ? family : 'DOC',
    contentHash: sha256(`unresolved:${targetId}`),
    provenance: { registry: `unresolved:${targetId}` },
    payload: {},
  };
  return derivePackageKoId(synthetic, pkg);
}

/**
 * Cast a parsed package into a KnowledgeObjectStore.
 *
 * Returns { created, deduped, objectsCast, expectedLinks, attachedLinks, createdLinks,
 * resolvedLinks, unresolvedLinks, unresolvedEntries, preExistingObjects }.
 */
export function castPackage(store, pkg) {
  if (!pkg || !Array.isArray(pkg.objects))
    throw new VerificationError('knowledge package: objects must be an array');
  const preExistingObjects = store.count();
  const byId = new Map();
  const expected = new Map();

  for (const obj of pkg.objects) {
    if (!obj || typeof obj.id !== 'string' || obj.id === '')
      throw new VerificationError('knowledge package: every object needs a non-empty id');
    if (byId.has(obj.id))
      throw new VerificationError(`knowledge package: duplicate id '${obj.id}'`);
    const input = projectObject(obj, pkg);
    const result = store.put(input);
    byId.set(obj.id, result.object.id);
    for (const link of obj.typedLinks ?? []) {
      if (!PACKAGE_LINK_TYPES.includes(link.type))
        throw new VerificationError(`unknown typed link type '${link.type}' on ${obj.id}`);
      if (!TYPED_LINK_TYPES.includes(link.type))
        throw new VerificationError(`link type '${link.type}' is not registered in TYPED_LINK_TYPES`);
      if (typeof link.target !== 'string' || link.target === '')
        throw new VerificationError(`empty link target on ${obj.id}`);
      expected.set(linkKey(obj.id, link), { from: obj.id, ...link });
    }
  }

  // Objects are all present now; attach every link through the idempotent addLink path.
  // This also handles re-runs over an already-materialized store (put() short-circuits,
  // but addLink() still attaches any link that is not yet present).
  let createdLinks = 0;
  for (const link of expected.values()) {
    const fromKo = byId.get(link.from);
    if (!fromKo) throw new VerificationError(`missing source object '${link.from}'`);
    const toKo = resolveTargetKoId(link.target, byId, pkg);
    const attached = store.addLink(fromKo, { type: link.type, to: toKo });
    if (attached.created) createdLinks += 1;
  }

  // Zero-silent-drop integrity check: every expected link is present on its object's
  // stored links array, and the store's link table grew by exactly the expected count.
  let attachedLinks = 0;
  let resolvedLinks = 0;
  let unresolvedLinks = 0;
  let unresolvedEntries = 0;
  for (const obj of pkg.objects) {
    const ko = store.get(byId.get(obj.id));
    if (!ko) throw new VerificationError(`cast object '${obj.id}' missing after write`);
    for (const link of obj.typedLinks ?? []) {
      const found = ko.links.filter(
        (l) => l.type === link.type && l.to === resolveTargetKoId(link.target, byId, pkg),
      );
      if (found.length === 0)
        throw new VerificationError(
          `link dropped: ${obj.id} -${link.type}-> ${link.target}`,
        );
      attachedLinks += 1;
      for (const l of found) {
        if (l.resolved) resolvedLinks += 1;
        else unresolvedLinks += 1;
      }
    }
    unresolvedEntries += ko.unresolvedLinks.length;
  }
  const currentLinks = linkCount(store);
  const castLinkRows = store.db
    .prepare(
      `SELECT COUNT(*) AS n FROM knowledge_object_links l
       JOIN knowledge_objects o ON o.id = l.from_id
       WHERE json_extract(o.provenance, '$.producer') LIKE '${PRODUCER}/%'`,
    )
    .get().n;
  if (castLinkRows !== expected.size) {
    throw new VerificationError(
      `cast link row count mismatch: ${castLinkRows} ≠ expected ${expected.size}`,
    );
  }

  return {
    objectsCast: pkg.objects.length,
    created: store.count() - preExistingObjects,
    deduped: pkg.objects.length - (store.count() - preExistingObjects),
    expectedLinks: expected.size,
    attachedLinks,
    createdLinks,
    resolvedLinks,
    unresolvedLinks,
    unresolvedEntries,
    preExistingObjects,
    postObjects: store.count(),
    linkRows: currentLinks,
  };
}

function linkCount(store) {
  return store.db
    .prepare('SELECT COUNT(*) AS n FROM knowledge_object_links')
    .get().n;
}

function typedLinkCounts(store, koIds) {
  const counts = {};
  let resolved = 0;
  let unresolved = 0;
  for (const id of koIds) {
    const ko = store.get(id);
    if (!ko) continue;
    for (const l of ko.links) {
      counts[l.type] = (counts[l.type] ?? 0) + 1;
      if (l.resolved) resolved += 1;
      else unresolved += 1;
    }
  }
  return { counts, resolved, unresolved };
}

/** K-12 navigation proof: feature ko id → outgoing covers TC / incoming documented-in DOC,
 *  plus TC → evidenced-by RUN links (the package's evidence-for / evidenced-by pair). */
export function verifyNavigation(store, pkg, featureId) {
  // When pkg is given, resolve expected cast ids from the package; otherwise prove
  // navigation over whatever the store already contains.
  const candidates = pkg
    ? pkg.objects
        .filter((o) => o.id === featureId || o.payload?.title === featureId)
        .map((o) => derivePackageKoId(o, pkg))
    : null;
  const featureKo =
    candidates
      ?.map((id) => store.get(id))
      .find((o) => o && o.type === 'erp-feature') ??
    store
      .list({ type: 'erp-feature' })
      .find((o) => o.title === featureId || o.title.startsWith(`${featureId} ::`));
  if (!featureKo)
    throw new VerificationError(
      `FEAT knowledge object for '${featureId}' not found in store`,
    );
  const featureKoId = featureKo.id;

  const neighbors = store.list({ linkTarget: featureKoId });
  const byKoId = new Map(neighbors.map((o) => [o.id, o]));
  const covers = featureKo.links
    .filter((l) => l.type === 'covers' && l.resolved)
    .map((l) => byKoId.get(l.to) ?? store.get(l.to))
    .filter((o) => o && o.type === 'erp-test-case');
  const documentedIn = neighbors
    .filter((o) => o.type === 'erp-doc')
    .flatMap((o) => o.links.filter((l) => l.type === 'documented-in' && l.to === featureKoId));

  if (covers.length === 0)
    throw new VerificationError(`no resolved 'covers' TC links for ${featureId}`);
  if (documentedIn.length === 0)
    throw new VerificationError(`no resolved 'documented-in' DOC links for ${featureId}`);

  const allCastKoIds = pkg
    ? pkg.objects.map((o) => derivePackageKoId(o, pkg))
    : store.list().map((o) => o.id);
  const nav = typedLinkCounts(store, allCastKoIds);
  const featureNav = typedLinkCounts(store, [featureKoId, ...neighbors.map((o) => o.id)]);
  return {
    featureId,
    featureKoId,
    featureTitle: featureKo.title,
    coversTcCount: covers.length,
    coversTcSample: covers.slice(0, 3).map((o) => ({ id: o.id, title: o.title })),
    documentedInDocCount: documentedIn.length,
    documentedInDocSample: neighbors
      .filter((o) => o.type === 'erp-doc')
      .slice(0, 3)
      .map((o) => ({ id: o.id, title: o.title })),
    evidenceForCount: neighbors
      .flatMap((o) => o.links)
      .filter((l) => l.type === 'evidenced-by' && l.resolved).length,
    resolvedLinks: nav.resolved,
    unresolvedLinks: nav.unresolved,
    neighborLinkCounts: featureNav.counts,
    totalLinkRows: linkCount(store),
    totalObjects: store.count(),
  };
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(
      [
        'cast-erp-knowledge-objects.mjs — cast analyzed/erp-knowledge/knowledge.json into the object graph',
        '  --input <knowledge.json>       source package (default analyzed/erp-knowledge/knowledge.json)',
        `  --db <sqlite>                  target knowledge-object store (default ${DEFAULT_DB})`,
        `  --blobs <dir>                  target blob root (default ${DEFAULT_BLOBS})`,
        '  --verify-navigation <featureId> verify FEAT → covers TC / documented-in DOC (default FIN-VOUCHER-001)',
      ].join('\n') + '\n',
    );
    return 0;
  }
  assertWritableTarget(args.db, '--db');
  assertWritableTarget(args.blobs, '--blobs');
  assertReadOnlyInput(args.input);
  const store = new KnowledgeObjectStore(args.db, args.blobs);
  try {
    if (args.verifyNavigation !== null) {
      // With an explicit --input, validate against that package; otherwise navigate the
      // existing store directly (so a verification run never needs the analyzed/ file).
      const pkg = args.inputExplicit ? readKnowledgePackage(args.input) : null;
      const nav = verifyNavigation(
        store,
        pkg,
        args.verifyNavigation || 'FIN-VOUCHER-001',
      );
      process.stdout.write(JSON.stringify(nav, null, 2) + '\n');
      return 0;
    }
    const pkg = readKnowledgePackage(args.input);
    const result = castPackage(store, pkg);
    if (result.attachedLinks !== result.expectedLinks)
      throw new VerificationError('link attachment count mismatch');
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  } finally {
    store.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (e) {
    process.stderr.write(`${e.name}: ${e.message}\n`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  }
}
