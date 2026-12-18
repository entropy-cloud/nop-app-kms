// src/library.ts — versioned YAML library registry (design §1, knowledge-query.md
// §Library Registry). A library names exactly one corpus and one disposable index;
// a request resolves to one library and can never widen into another one's index.
//
// The built-in default is the frozen single-library shape: storage binds config.corpus
// and index binds config.index.root/kb.sqlite (today index-data/kb.sqlite). Named
// libraries bind index-data/<library>/kb.sqlite; the default path exception exists
// solely to keep the frozen index contract (and legacy /search bytes) unchanged.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PACKAGE_ROOT, resolvePath } from './config.ts';
import { stderrLine } from './log.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load(text: string): unknown };

export const DEFAULT_LIBRARY_ID = 'default';

/** WI8 three-state resource verdict (design §3). */
export type AccessVerdict = 'allow' | 'deny' | 'require-approval';

/** Caller attributes used by the resource-level visibility check. */
export interface RequestIdentity {
  user?: string | null;
  department?: string | null;
  departments?: readonly string[];
}

export interface LibraryAccess {
  /** Access verdict for callers not named in `readers` / `departments`.
   *  A boolean is the legacy "is default library" marker and means `allow`. */
  default: boolean | AccessVerdict;
  readers?: string[];
  departments?: string[];
}

/** Optional capability opt-ins (design §4). `claims` enables claim chunks only for the
 *  library that declares it; `wiki` does the same for published wiki-page chunks;
 *  `entryCondition` records the operator policy gate (two manual versions or fact-level
 *  stale detection) that justified an opt-in. */
export interface LibraryFeatures {
  claims?: boolean;
  wiki?: boolean;
  entryCondition?: string;
  /** WI7 router outline summary, kept here so registry records stay assignable to RouterLibrary. */
  outline?: string;
}

export interface LibraryRecord {
  id: string;
  name: string;
  description?: string;
  storage: { provider: string; location: string };
  layout: string;
  profile: string;
  access: LibraryAccess;
  index: { path: string; build?: string };
  features?: LibraryFeatures;
}

export interface LibraryRegistry {
  version: number;
  defaultLibrary: string;
  libraries: LibraryRecord[];
}

/** Unknown/missing library argument: a bad request parameter, never an internal error. */
export class LibraryError extends Error {
  readonly code = 'nop.err.kq.search.invalid-parameter';
  readonly param = 'library';

  constructor(message: string) {
    super(message);
    this.name = 'LibraryError';
  }
}

/** The single-library registry used when config.libraries is absent. */
export function defaultRegistry(
  config: any,
  repoRoot: string,
  packageRoot: string = PACKAGE_ROOT,
): LibraryRegistry {
  const corpus = String(config?.corpus || 'analyzed');
  const indexRoot = String(config?.index?.root || 'index-data');
  const record: LibraryRecord = {
    id: DEFAULT_LIBRARY_ID,
    name: 'Default',
    description: 'Built-in single library (frozen default index contract)',
    storage: { provider: 'filesystem', location: resolvePath(corpus, repoRoot) },
    layout: 'analyzed-pipeline-v1',
    profile: 'default',
    access: { default: true },
    index: { path: path.join(resolvePath(indexRoot, packageRoot), 'kb.sqlite') },
  };
  return { version: 1, defaultLibrary: DEFAULT_LIBRARY_ID, libraries: [record] };
}

/** The library id rule (shared with the NopKms registry operations): no path
 *  separators, no `..`, no leading/trailing space, not empty or `.`. */
export function validateLibraryId(raw: unknown): string {
  const id = String(raw ?? '');
  if (
    !id ||
    id !== id.trim() ||
    id.includes('/') ||
    id.includes('\\') ||
    id.includes('..') ||
    id === '.'
  ) {
    throw new Error(`invalid library id: ${JSON.stringify(raw)}`);
  }
  return id;
}

function normalizeRecord(
  raw: unknown,
  config: any,
  repoRoot: string,
  packageRoot: string,
  seen: Set<string>,
): LibraryRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('library registry entries must be mappings');
  const src = raw as Record<string, any>;
  const id = validateLibraryId(src.id);
  if (seen.has(id)) throw new Error(`duplicate library id: ${id}`);
  seen.add(id);
  const storage = src.storage ?? {};
  if (!storage || typeof storage !== 'object' || Array.isArray(storage))
    throw new Error(`library ${id}: storage must be a mapping`);
  const idx = src.index ?? {};
  if (!idx || typeof idx !== 'object' || Array.isArray(idx))
    throw new Error(`library ${id}: index must be a mapping`);
  const access = src.access ?? {};
  if (!access || typeof access !== 'object' || Array.isArray(access))
    throw new Error(`library ${id}: access must be a mapping`);
  const accessDefault: LibraryAccess['default'] =
    access.default === 'allow' ||
    access.default === 'deny' ||
    access.default === 'require-approval'
      ? access.default
      : Boolean(access.default);
  const record: LibraryRecord = {
    id,
    name: typeof src.name === 'string' && src.name ? src.name : id,
    storage: {
      provider: String(storage.provider || 'filesystem'),
      location: resolvePath(String(storage.location || config?.corpus || 'analyzed'), repoRoot),
    },
    layout: String(src.layout || 'analyzed-pipeline-v1'),
    profile: String(src.profile || 'default'),
    access: { default: accessDefault },
    index: {
      path: resolvePath(String(idx.path || path.join('index-data', id, 'kb.sqlite')), packageRoot),
    },
  };
  if (typeof src.description === 'string') record.description = src.description;
  if (Array.isArray(access.readers)) record.access.readers = access.readers.map(String);
  if (Array.isArray(access.departments)) record.access.departments = access.departments.map(String);
  if (typeof idx.build === 'string') record.index.build = idx.build;
  if (src.features !== undefined) {
    if (!src.features || typeof src.features !== 'object' || Array.isArray(src.features))
      throw new Error(`library ${id}: features must be a mapping`);
    const features: LibraryFeatures = {};
    for (const key of Object.keys(src.features)) {
      if (key !== 'claims' && key !== 'wiki' && key !== 'entryCondition' && key !== 'outline')
        throw new Error(`library ${id}: unknown features key: ${key}`);
    }
    if (src.features.claims !== undefined) {
      if (typeof src.features.claims !== 'boolean')
        throw new Error(`library ${id}: features.claims must be a boolean`);
      features.claims = src.features.claims;
    }
    if (src.features.entryCondition !== undefined) {
      if (typeof src.features.entryCondition !== 'string')
        throw new Error(`library ${id}: features.entryCondition must be a string`);
      features.entryCondition = src.features.entryCondition;
    }
    if (src.features.wiki !== undefined) {
      if (typeof src.features.wiki !== 'boolean')
        throw new Error(`library ${id}: features.wiki must be a boolean`);
      features.wiki = src.features.wiki;
    }
    if (src.features.outline !== undefined) {
      if (typeof src.features.outline !== 'string')
        throw new Error(`library ${id}: features.outline must be a string`);
      features.outline = src.features.outline;
    }
    if (features.claims === true && !(features.entryCondition ?? '').trim())
      stderrLine(
        `library ${id}: features.claims enabled without an entry-condition note; ` +
          'record two manual versions or fact-level stale detection in features.entryCondition',
      );
    if (features.wiki === true && !(features.entryCondition ?? '').trim())
      stderrLine(
        `library ${id}: features.wiki enabled without an entry-condition note; ` +
          'record the human publication ruling in features.entryCondition',
      );
    if (Object.keys(features).length) record.features = features;
  }
  return record;
}

/** Read config.libraries (YAML path relative to packageRoot) or synthesize the default. */
export function loadRegistry(
  config: any,
  repoRoot: string,
  packageRoot: string = PACKAGE_ROOT,
): LibraryRegistry {
  const rawPath = config?.libraries;
  if (rawPath === undefined || rawPath === null || rawPath === '')
    return defaultRegistry(config, repoRoot, packageRoot);
  const file = resolvePath(String(rawPath), packageRoot);
  let doc: any;
  try {
    doc = yaml.load(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read library registry ${file}: ${(e as Error).message}`);
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.libraries) || !doc.libraries.length)
    throw new Error(`library registry ${file} must define a non-empty libraries array`);
  const defaultLibrary = String(doc.defaultLibrary ?? DEFAULT_LIBRARY_ID);
  validateLibraryId(defaultLibrary);
  const seen = new Set<string>();
  const libraries = doc.libraries.map((entry: unknown) =>
    normalizeRecord(entry, config, repoRoot, packageRoot, seen),
  );
  if (!seen.has(defaultLibrary))
    throw new Error(`library registry ${file}: defaultLibrary ${defaultLibrary} is not registered`);
  const version = Number(doc.version);
  return {
    version: Number.isInteger(version) && version > 0 ? version : 1,
    defaultLibrary,
    libraries,
  };
}

export function findLibrary(registry: LibraryRegistry, id: string): LibraryRecord | null {
  return registry.libraries.find((lib) => lib.id === id) ?? null;
}

/** Absent/null/empty selects the registry default; an unknown id is a 400 parameter error. */
export function resolveLibraryArg(registry: LibraryRegistry, arg: unknown): LibraryRecord {
  const id =
    arg === undefined || arg === null || arg === '' ? registry.defaultLibrary : String(arg);
  const record = findLibrary(registry, id);
  if (!record) throw new LibraryError(`unknown library: ${id}`);
  return record;
}

/** Every registered library starts visible; visibility is filtered by checkVisibility. */
export function visibleLibraries(registry: LibraryRegistry): LibraryRecord[] {
  return registry.libraries;
}

/**
 * WI8 resource-level check: operation + subdomain + identity -> allow | deny |
 * require-approval. `operation` is part of the policy key and is reserved for future
 * per-operation rules; the delivered default policy is operation-independent, so it is
 * accepted but does not change the verdict. The default (no `access` block, a legacy
 * boolean, or `default: allow`) allows everything, preserving single-user behavior.
 */
export function checkVisibility(
  registry: LibraryRegistry,
  libraryId: string,
  operation: string,
  identity: RequestIdentity | null = null,
  scopes: readonly string[] = [],
): AccessVerdict {
  void operation;
  const lib = findLibrary(registry, String(libraryId ?? ''));
  if (!lib) return 'deny';
  const configured = lib.access.default;
  if (configured !== 'deny' && configured !== 'require-approval') return 'allow';

  const user = String(identity?.user ?? '');
  const departments = new Set(
    [
      identity?.department,
      ...(Array.isArray(identity?.departments) ? identity!.departments! : []),
    ]
      .filter((d): d is string => typeof d === 'string' && d.length > 0)
      .map(String),
  );
  if (user && Array.isArray(lib.access.readers) && lib.access.readers.includes(user)) return 'allow';
  if (
    [...departments].some((d) => Array.isArray(lib.access.departments) && lib.access.departments.includes(d))
  )
    return 'allow';
  // An admin-scoped token is the operator override for a denied/approval-gated library.
  if (Array.isArray(scopes) && scopes.includes('admin')) return 'allow';
  return configured;
}

/**
 * Record a require-approval ruling as a YAML workitem under the library's workdir,
 * following the repo convention (`<corpusRoot>/<doc>/workitems/*.yaml`; no document is
 * involved here, so the library-level `workitems/` is used). The key is stable for the
 * same library + operation + caller, so retries do not create duplicate workitems.
 * The corpus path is explicit so a library that exists only in the NopKms registry
 * (no YAML entry) still gets its workitem.
 */
export function recordLibraryApprovalWorkitem(
  libraryId: string,
  corpusPath: string,
  operation: string,
  identity: RequestIdentity | null,
): string | null {
  if (!libraryId || !corpusPath) return null;
  const user = String(identity?.user ?? '');
  const digest = createHash('sha256')
    .update(JSON.stringify([libraryId, operation, user]))
    .digest('hex')
    .slice(0, 16);
  const workitemKey = `approval-${libraryId}-${digest}`;
  const dir = path.join(corpusPath, 'workitems');
  const file = path.join(dir, `${workitemKey}.yaml`);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    const text = [
      `key: ${JSON.stringify(workitemKey)}`,
      'kind: policy-approval',
      'status: pending',
      `operation: ${JSON.stringify(operation)}`,
      `library: ${JSON.stringify(libraryId)}`,
      `requestedBy: ${JSON.stringify(user || 'anonymous')}`,
      'reason: require-approval',
      `createdAt: ${JSON.stringify(new Date().toISOString())}`,
      '',
    ].join('\n');
    writeFileSync(file, text);
  }
  return workitemKey;
}

/** YAML-registry entry of a library; returns null when the registry has no such entry. */
export function recordApprovalWorkitem(
  registry: LibraryRegistry,
  libraryId: string,
  operation: string,
  identity: RequestIdentity | null,
  repoRoot: string,
): string | null {
  const lib = findLibrary(registry, String(libraryId ?? ''));
  if (!lib) return null;
  return recordLibraryApprovalWorkitem(
    lib.id,
    corpusPathFor(lib, repoRoot),
    operation,
    identity,
  );
}

export function indexPathFor(record: LibraryRecord, packageRoot: string = PACKAGE_ROOT): string {
  return resolvePath(record.index.path, packageRoot);
}

export function corpusPathFor(record: LibraryRecord, repoRoot: string): string {
  return resolvePath(record.storage.location, repoRoot);
}
