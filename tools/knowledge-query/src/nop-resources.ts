// src/nop-resources.ts — nop-entropy VFS resource index (WI4; contract:
// docs/design/nop-platform-knowledge-governance-design.md §2.5).
//
// HARD CONTRACT: KMS never parses XDSL content. Every fact stored here comes from
// paths (extension/filename/directory conventions) or from plain YAML `app.module.yaml`
// manifests (solely the `dependsOn` list — §2.5 names it as the module-structure
// source). The collector below only ever lists directories and reads `app.module.yaml`;
// DSL resource files (.view.xml/.xbiz/.xmeta/.orm.xml/.flux.json) are never opened.
// tests/nop-resources.test.ts carries the sentinel proof.
//
// Degraded granularity: until the nop-code resource-dependency export lands (nop-entropy
// roadmap WI1/WI3 — the promotion trigger for the `nop-code-export` branch), every row
// is labeled `granularity='path-list'`: kind/module/delta attribution is inferred from
// naming conventions only and may be coarser than the future export.
//
// Phase 2 Decision — collector seam: `ingestNopResources({ source })` is the single
// entry. `path-list` is implemented; `nop-code-export` throws a documented
// not-implemented error so the typed seam cannot be silently half-used.
//
// Phase 3 Decision — module containment edges: §2.5 registers only `nop-module-dep`
// and `nop-delta-override`, but without an edge between a module node and its
// resources a module node would be an unreachable island (dependency edges connect
// modules only), and the plan's Phase 3 exit criterion (module -> delta resource ->
// base, cold traversal) would be unsatisfiable. Alternatives rejected: (a) no
// containment edges — fails the exit criterion; (b) overloading `nop-module-dep` for
// containment — conflates dependsOn with membership and pollutes kind-filtered
// navigation. Chosen: a third registered edge kind `nop-resource-of` (module ->
// resource), recorded here and in docs/architecture/knowledge-query.md.
//
// Phase 3 Decision — library filtering: nop-resource edges carry NO `library` tag, so
// `filterEdgesForLibrary` keeps them visible to every library. Reason: the nop graph
// is corpus-level platform structure collected once per index, not per-library
// published data; tagging it to a collecting library would hide platform modules from
// every other library for no isolation benefit.

import { globSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load(text: string): unknown };

export const DSL_KINDS = ['view', 'xbiz', 'xmeta', 'orm', 'flux'] as const;

export type DslKind = (typeof DSL_KINDS)[number];

/** `other` = kind not inferable from the path (kept queryable, never dropped). */
export type ResourceKind = DslKind | 'other' | 'module';

export const NOP_EDGE_KINDS = ['nop-module-dep', 'nop-delta-override', 'nop-resource-of'] as const;

export type NopEdgeKind = (typeof NOP_EDGE_KINDS)[number];

export interface PathClassification {
  dslKind: ResourceKind;
  /** the parent directory of the file — the module directory in nop-entropy layout */
  moduleId: string | null;
  /** the directory segment after a `_delta` segment, else null */
  deltaLayer: string | null;
  /** the path with the `_delta/<layer>` segments removed (override pairing target) */
  basePath: string | null;
}

// order matters only in that more specific suffixes are listed together; the suffixes
// are mutually exclusive so a single first-match scan is deterministic
const SUFFIX_KINDS: [string, DslKind][] = [
  ['.view.xml', 'view'],
  ['.orm.xml', 'orm'],
  ['.xbiz', 'xbiz'],
  ['.xmeta', 'xmeta'],
  ['.flux.json', 'flux'],
];

/** Pure path classification: naming conventions only, no filesystem access, no
 *  content reads. Returns null only for paths with no usable segments (empty,
 *  separators only) — the collector stores such rows as `dslKind='other'` rather
 *  than dropping them. */
export function classifyVfsPath(rawPath: string): PathClassification | null {
  if (typeof rawPath !== 'string') return null;
  const clean = rawPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .split('/')
    .filter((seg) => seg.length > 0);
  if (!clean.length) return null;
  let pathSegs = clean;
  let deltaLayer: string | null = null;
  let basePath: string | null = null;
  const deltaIdx = clean.indexOf('_delta');
  if (deltaIdx !== -1 && deltaIdx + 1 < clean.length) {
    deltaLayer = clean[deltaIdx + 1];
    basePath = clean.filter((_, i) => i !== deltaIdx && i !== deltaIdx + 1).join('/') || null;
    pathSegs = basePath ? basePath.split('/') : [];
  }
  const fileName = pathSegs.length ? pathSegs[pathSegs.length - 1] : '';
  const hit = SUFFIX_KINDS.find(([suffix]) => fileName.endsWith(suffix));
  return {
    dslKind: hit ? hit[1] : 'other',
    moduleId: pathSegs.length > 1 ? pathSegs.slice(0, -1).join('/') : null,
    deltaLayer,
    basePath,
  };
}

// ---- collection model ----------------------------------------------------------

export interface NopResource {
  /** graph node id convention: `nop-module:<moduleId>` or `nop-resource:<vfsPath>` */
  id: string;
  /** path below the collected VFS root, posix separators */
  vfsPath: string;
  dslKind: ResourceKind;
  moduleId: string | null;
  deltaLayer: string | null;
  granularity: 'path-list';
}

export interface NopResourceEdge {
  fromId: string;
  toId: string;
  edgeKind: NopEdgeKind;
  granularity: 'path-list';
}

export interface PathListCollection {
  resources: NopResource[];
  edges: NopResourceEdge[];
}

export const MODULE_NODE_PREFIX = 'nop-module:';
export const RESOURCE_NODE_PREFIX = 'nop-resource:';

const MODULE_MANIFEST = 'app.module.yaml';

// ---- multi-root inputs (Phase 1) -----------------------------------------------

/** A path with any of these segments is a generated/build tree, never a VFS root
 *  (the erp checkout alone has 113 `_vfs` directories under `target/`). */
const EXCLUDED_ROOT_SEGMENTS = new Set(['target', 'node_modules', '_dump', '.git']);

const GLOB_META_RE = /[*?[\]{}]/;

/** Normalize a configured `vfs-root` value (string or array of candidates) into
 *  trimmed, non-empty, unique strings in first-occurrence order. Non-string entries
 *  are ignored, never stringified. */
export function normalizeVfsRoots(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Expand configured entries into concrete root directories, preserving entry order
 *  (order is priority). Entries without glob metacharacters pass through verbatim and
 *  are not required to exist (the traversal silently degrades on unreadable roots, the
 *  pre-existing contract). Glob entries expand through `node:fs` globSync, keep
 *  directories only, drop any path with a generated segment
 *  (`target`/`node_modules`/`_dump`/`.git`), and are path-sorted then deduped. */
export function expandVfsRoots(entries: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (p: string): void => {
    if (seen.has(p)) return;
    seen.add(p);
    out.push(p);
  };
  for (const entry of entries) {
    if (!GLOB_META_RE.test(entry)) {
      add(entry);
      continue;
    }
    let matches: string[] = [];
    try {
      matches = globSync(entry, {
        exclude: (p: string) => p.split('/').some((seg) => EXCLUDED_ROOT_SEGMENTS.has(seg)),
      });
    } catch {
      continue; // malformed glob: zero matches, surfaced by the caller's zero-match error
    }
    matches.sort((a, b) => a.localeCompare(b));
    for (const match of matches) {
      if (match.split('/').some((seg) => EXCLUDED_ROOT_SEGMENTS.has(seg))) continue;
      try {
        if (!statSync(match).isDirectory()) continue;
      } catch {
        continue;
      }
      add(match);
    }
  }
  return out;
}

function moduleIdOf(resource: NopResource): string | null {
  return resource.dslKind === 'module' ? resource.vfsPath : resource.moduleId;
}

/** Path-list collector: `readdirSync` recursion over one or more VFS roots merged into
 *  the same `nop-resource:<vfsPath>` namespace (the first configured root wins for a
 *  duplicate vfsPath). Reads ONLY `app.module.yaml` manifests (for `dependsOn`). DSL
 *  resource file contents are never opened (sentinel-tested). Delta pairing and module
 *  containment run in a second pass over every collected row, so a delta under one root
 *  pairs with its base under another. Deterministic: rows sorted by id.
 *  Empty inputs never reach a sink: no root after normalization throws `requires
 *  vfsRoot`, a glob matching nothing throws `no VFS roots matched`, and the ingest seam
 *  refuses an empty collection before `replaceNopResources`. */
export function collectPathListResources(vfsRoot: string | string[]): PathListCollection {
  const entries = normalizeVfsRoots(vfsRoot);
  if (!entries.length) throw new Error('collectPathListResources: requires vfsRoot');
  const roots = expandVfsRoots(entries);
  if (!roots.length) throw new Error(`no VFS roots matched: ${entries.join(', ')}`);
  const resources = new Map<string, NopResource>();
  const edges = new Map<string, NopResourceEdge>();
  // classification per resource id (basePath is pairing-only, not a stored column)
  const classes = new Map<string, PathClassification>();
  const ensureModule = (moduleId: string): NopResource => {
    const id = `${MODULE_NODE_PREFIX}${moduleId}`;
    const existing = resources.get(id);
    if (existing) return existing;
    const row: NopResource = {
      id,
      vfsPath: moduleId,
      dslKind: 'module',
      moduleId: null,
      deltaLayer: null,
      granularity: 'path-list',
    };
    resources.set(id, row);
    return row;
  };
  const addEdge = (fromId: string, toId: string, edgeKind: NopEdgeKind): void => {
    const key = `${fromId}\u0000${toId}\u0000${edgeKind}`;
    if (!edges.has(key)) edges.set(key, { fromId, toId, edgeKind, granularity: 'path-list' });
  };

  for (const root of roots) {
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop() as string;
      let dirents;
      try {
        dirents = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue; // unreadable subtree: degrade silently, never throw mid-collection
      }
      const rel = (name: string) => path.relative(root, path.join(dir, name)).replace(/\\/g, '/');
      if (dirents.some((ent) => ent.isFile() && ent.name === MODULE_MANIFEST)) {
        const moduleId = rel(MODULE_MANIFEST).replace(`/${MODULE_MANIFEST}`, '');
        const moduleRow = ensureModule(moduleId);
        // plain YAML manifest, NOT XDSL: §2.5 names app.module.yaml dependsOn as the
        // module-structure source; only this file's content is ever read
        try {
          const doc = yaml.load(readFileSync(path.join(dir, MODULE_MANIFEST), 'utf8')) as {
            dependsOn?: unknown;
          } | null;
          const deps = Array.isArray(doc?.dependsOn) ? (doc?.dependsOn as unknown[]) : [];
          for (const dep of deps) {
            if (typeof dep !== 'string' || dep === '') continue;
            const depRow = ensureModule(dep);
            addEdge(moduleRow.id, depRow.id, 'nop-module-dep');
          }
        } catch {
          /* unreadable manifest: module stays dep-less (Phase 2 Decision) */
        }
      }
      for (const ent of dirents) {
        const full = path.join(dir, ent.name);
        // module manifests become module nodes (with dependsOn edges), not resources
        if (ent.isFile() && ent.name === MODULE_MANIFEST) continue;
        if (ent.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!ent.isFile()) continue;
        const vfsPath = rel(ent.name);
        const id = `${RESOURCE_NODE_PREFIX}${vfsPath}`;
        if (resources.has(id)) continue; // first configured root wins
        const cls = classifyVfsPath(vfsPath) ?? {
          dslKind: 'other' as ResourceKind,
          moduleId: null,
          deltaLayer: null,
          basePath: null,
        };
        classes.set(id, cls);
        resources.set(id, {
          id,
          vfsPath,
          dslKind: cls.dslKind,
          moduleId: cls.moduleId,
          deltaLayer: cls.deltaLayer,
          granularity: 'path-list',
        });
      }
    }
  }

  // second pass (all rows known): delta override pairing + module containment edges
  for (const row of [...resources.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    if (row.dslKind === 'module') continue;
    const cls = classes.get(row.id);
    if (
      cls?.deltaLayer &&
      cls.basePath &&
      resources.has(`${RESOURCE_NODE_PREFIX}${cls.basePath}`)
    ) {
      addEdge(row.id, `${RESOURCE_NODE_PREFIX}${cls.basePath}`, 'nop-delta-override');
    }
    const moduleId = moduleIdOf(row);
    if (moduleId) addEdge(ensureModule(moduleId).id, row.id, 'nop-resource-of');
  }
  return {
    resources: [...resources.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...edges.values()].sort(
      (a, b) =>
        a.fromId.localeCompare(b.fromId) ||
        a.toId.localeCompare(b.toId) ||
        a.edgeKind.localeCompare(b.edgeKind),
    ),
  };
}

// ---- collector seam (single entry; Phase 2 Decision) ---------------------------

/** Structural write seam so this module stays decoupled from src/store.ts (whose
 *  `Store.replaceNopResources` is the concrete implementation). */
export interface NopResourceSink {
  replaceNopResources(resources: NopResource[], edges: NopResourceEdge[]): void;
}

export interface IngestNopResourcesInput {
  source: 'path-list' | 'nop-code-export';
  /** required for `path-list`: one or more VFS roots to walk (glob entries allowed);
   *  root order is priority order for duplicate vfs paths */
  vfsRoot?: string | string[];
  sink: NopResourceSink;
}

export interface IngestNopResourcesResult {
  source: 'path-list' | 'nop-code-export';
  resources: number;
  edges: number;
}

export function ingestNopResources(input: IngestNopResourcesInput): IngestNopResourcesResult {
  if (input.source === 'nop-code-export') {
    throw new Error(
      'nop-code-export source is not implemented: WI4 ships the path-list collector only ' +
        '(design §2.5 degraded granularity). Promotion trigger: nop-entropy roadmap WI1/WI3 ' +
        'delivers the resource-dependency export — reopen this branch then, additively.',
    );
  }
  const roots = normalizeVfsRoots(input.vfsRoot);
  if (!roots.length) {
    throw new Error('ingestNopResources: source=path-list requires vfsRoot');
  }
  const collected = collectPathListResources(roots);
  if (!collected.resources.length) {
    // never let an empty collection clear an existing graph through replaceNopResources
    throw new Error(`no VFS resources collected under: ${roots.join(', ')}`);
  }
  input.sink.replaceNopResources(collected.resources, collected.edges);
  return {
    source: input.source,
    resources: collected.resources.length,
    edges: collected.edges.length,
  };
}
