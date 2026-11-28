// lib/scan.mjs — deterministic, read-only source scanner for the wiki planner.
// Reads a synthetic corpus workdir or a repository root into a byte-stable
// intermediate. No parser dependency, no model call, no writes to the source.
// Output carries only data available on disk: relative paths, declared evidence
// surfaces, simple textual fan-in counts and declared coverage gaps.

import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseYaml } from './yaml.mjs';

export const SCAN_VERSION = 1;
export const CHAPTER_LIST_FILE = 'chapter-list.yaml';
export const SHAPE_FILE = 'wiki-shape.yaml';
export const SURFACES_FILE = 'evidence-surfaces.yaml';
export const CORPUS_SURFACE = 'pdf-corpus';
export const REPO_SURFACE = 'git-repo';
export const MAX_INPUT_BYTES = 65536;

const INLINE_SURFACE_RE = /<!--\s*wiki-evidence-surface:\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*-->/;
const INLINE_SKIP_RE = /<!--\s*wiki-skip:\s*([^\r\n]*?)\s*-->/;
const IGNORED_DIRS = new Set(['.git', 'node_modules']);
const PLANNER_MARKERS = new Set([SHAPE_FILE, SURFACES_FILE, CHAPTER_LIST_FILE]);
const INVENTORY_EXT = new Set([
  '.md', '.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.yaml', '.yml',
  '.sh', '.py', '.java', '.go', '.rs', '.css', '.scss', '.html',
]);

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonical(value[key]);
    return out;
  }
  return value;
}

/** Canonical JSON with alphabetically sorted keys and two-space indentation. */
export function serializeScan(scan) {
  return JSON.stringify(canonical(scan), null, 2);
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function slug(value) {
  const text = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return text || 'item';
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Roots must be real, existing directories with no traversal token in the
 * caller-supplied path. Backslashes and NUL bytes are refused so a root cannot
 * alias a different location through a Windows-style or truncated path.
 */
export async function assertSafeRoot(root) {
  if (typeof root !== 'string' || !root.trim()) {
    throw new Error('unsupported root: expected a non-empty directory path');
  }
  if (root.includes('\0')) throw new Error('unsupported root: NUL byte in path');
  if (root.includes('\\')) throw new Error('unsupported root: backslash in path');
  if (root.split(/[\\/]/).includes('..')) {
    throw new Error(`unsupported root: '..' segment in path: ${root}`);
  }
  const abs = path.resolve(root);
  let info;
  try {
    info = await stat(abs);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`unsupported root: not found: ${root}`);
    throw error;
  }
  if (!info.isDirectory()) throw new Error(`unsupported root: not a directory: ${root}`);
  return abs;
}

/** Resolve a source-relative path and refuse any attempt to leave the root. */
export function resolveInsideRoot(root, relative, label) {
  if (typeof relative !== 'string' || !relative.trim()) {
    throw new Error(`${label}: empty path`);
  }
  if (relative.includes('\0') || relative.includes('\\')) {
    throw new Error(`${label}: unsafe path ${relative}`);
  }
  if (path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative)) {
    throw new Error(`${label}: absolute path ${relative}`);
  }
  const segments = relative.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error(`${label}: traversal or empty segment in ${relative}`);
  }
  const resolved = path.resolve(root, ...segments);
  const inside = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved === root || !resolved.startsWith(inside)) {
    throw new Error(`${label} escapes root: ${relative}`);
  }
  return resolved;
}

function gap(kind, relative, reason) {
  return { kind, path: relative, reason: String(reason ?? '').trim() || 'unspecified' };
}

function sortGaps(gaps) {
  return gaps.slice().sort((a, b) => compareText(a.path, b.path)
    || compareText(a.kind, b.kind)
    || compareText(a.reason, b.reason));
}

function dedupeIds(entries) {
  const used = new Set();
  for (const entry of entries) {
    let candidate = slug(entry.id);
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${slug(entry.id)}-${suffix}`;
      suffix += 1;
    }
    entry.id = candidate;
    used.add(candidate);
  }
  return entries;
}

async function anyEntry(root) {
  try {
    return (await readdir(root)).length > 0;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Read the operator declaration from <root>/wiki-shape.yaml and cross-check it
 * with the on-disk layout. Returns `shape` plus the `declaredShape` token the
 * operator must confirm; an unknown or conflicting declaration is an error.
 */
export async function detectShape(rootArg) {
  const root = await assertSafeRoot(rootArg);
  const declaredFile = path.join(root, SHAPE_FILE);
  let declared = null;
  try {
    declared = parseYaml(await readFile(declaredFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  let inferred = null;
  if (await exists(path.join(root, CHAPTER_LIST_FILE)) || await exists(path.join(root, 'chapters'))) {
    inferred = 'corpus';
  } else if (await anyEntry(root)) {
    inferred = 'repo';
  }

  let shape;
  let sourceKind;
  if (declared !== null) {
    if (!declared || typeof declared !== 'object' || Array.isArray(declared)) {
      throw new Error(`${SHAPE_FILE}: expected a mapping with shape: corpus|repo`);
    }
    if (declared.shape !== 'corpus' && declared.shape !== 'repo') {
      throw new Error(`unsupported declared shape: ${String(declared.shape)}`);
    }
    if (inferred && inferred !== declared.shape) {
      throw new Error(`declared shape ${declared.shape} conflicts with detected shape ${inferred}`);
    }
    shape = declared.shape;
    sourceKind = declared.source === CORPUS_SURFACE || declared.source === REPO_SURFACE
      ? declared.source
      : shape === 'corpus' ? CORPUS_SURFACE : REPO_SURFACE;
  } else {
    if (!inferred) throw new Error('unsupported root: no corpus or repository markers found');
    shape = inferred;
    sourceKind = shape === 'corpus' ? CORPUS_SURFACE : REPO_SURFACE;
  }
  const marker = declared !== null ? SHAPE_FILE : inferred === 'corpus' ? CHAPTER_LIST_FILE : 'directory inventory';
  return { shape, declaredShape: shape, sourceKind, marker };
}

async function readDeclaredSurfaces(root) {
  const file = path.join(root, SURFACES_FILE);
  let doc;
  try {
    doc = parseYaml(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const list = Array.isArray(doc) ? doc : doc && typeof doc === 'object' ? doc.surfaces : null;
  if (!Array.isArray(list) || list.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${SURFACES_FILE}: expected a list of surface names`);
  }
  return [...new Set(list.map((item) => item.trim()))].sort(compareText);
}

function normalizeChapter(item, index) {
  if (typeof item === 'string') {
    return { id: slug(item), path: item, role: 'chapter', evidenceSurface: undefined };
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error(`chapter-list.yaml[${index}]: expected a string or mapping`);
  }
  const relative = item.path ?? item.file;
  if (typeof relative !== 'string' || !relative.trim()) {
    throw new Error(`chapter-list.yaml[${index}]: path is required`);
  }
  return {
    id: slug(item.id ?? item.slug ?? relative),
    path: relative,
    role: typeof item.role === 'string' && item.role.trim() ? item.role.trim() : 'chapter',
    evidenceSurface: typeof item.evidenceSurface === 'string' && item.evidenceSurface.trim()
      ? item.evidenceSurface.trim()
      : undefined,
  };
}

async function readChapterList(root) {
  const file = path.join(root, CHAPTER_LIST_FILE);
  let doc;
  try {
    doc = parseYaml(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      const dir = path.join(root, 'chapters');
      let names;
      try {
        names = (await readdir(dir)).filter((name) => name.endsWith('.md')).sort(compareText);
      } catch (inner) {
        if (inner.code === 'ENOENT') return [];
        throw inner;
      }
      return names.map((name) => `chapters/${name}`);
    }
    throw error;
  }
  const list = Array.isArray(doc) ? doc : doc && typeof doc === 'object' ? doc.chapters : null;
  if (!Array.isArray(list)) throw new Error(`${CHAPTER_LIST_FILE}: expected a list of chapters`);
  return list;
}

async function readCapped(abs) {
  const info = await stat(abs);
  const buffer = await readFile(abs);
  const capped = buffer.subarray(0, MAX_INPUT_BYTES);
  return {
    text: capped.toString('utf8'),
    truncated: info.size > MAX_INPUT_BYTES,
    fingerprint: sha256(capped),
  };
}

/** Scan a synthetic corpus workdir into a deterministic chapter inventory. */
export async function scanCorpus(rootArg) {
  const root = await assertSafeRoot(rootArg);
  const declared = await detectShape(root);
  if (declared.shape !== 'corpus') {
    throw new Error(`scanCorpus: root declares shape ${declared.shape}, expected corpus`);
  }

  const raw = await readChapterList(root);
  const declaredSurfaces = await readDeclaredSurfaces(root);
  const entries = [];
  const gaps = [];

  for (const [index, item] of raw.entries()) {
    const chapter = normalizeChapter(item, index);
    const label = `chapter-list.yaml[${index}].path`;
    const abs = resolveInsideRoot(root, chapter.path, label);
    let info;
    try {
      info = await stat(abs);
    } catch (error) {
      if (error.code === 'ENOENT') {
        gaps.push(gap('skipped', chapter.path, 'chapter file is missing'));
        continue;
      }
      throw error;
    }
    if (!info.isFile()) {
      gaps.push(gap('skipped', chapter.path, 'chapter path is not a file'));
      continue;
    }

    const { text, truncated, fingerprint } = await readCapped(abs);
    if (truncated) {
      gaps.push(gap('truncated', chapter.path, `chapter exceeds ${MAX_INPUT_BYTES} bytes`));
    }
    const skip = INLINE_SKIP_RE.exec(text);
    if (skip) {
      gaps.push(gap('skipped', chapter.path, skip[1] || 'inline skip marker'));
      continue;
    }
    const inline = INLINE_SURFACE_RE.exec(text);
    const evidenceSurface = chapter.evidenceSurface
      ?? (inline ? inline[1] : undefined)
      ?? CORPUS_SURFACE;
    entries.push({
      id: chapter.id,
      path: chapter.path,
      role: chapter.role,
      evidenceSurface,
      fingerprint,
    });
  }

  entries.sort((a, b) => compareText(a.path, b.path));
  dedupeIds(entries);
  const evidenceSurfaces = [...new Set([
    ...declaredSurfaces,
    ...entries.map((entry) => entry.evidenceSurface),
  ])].sort(compareText);

  return {
    version: SCAN_VERSION,
    shape: 'corpus',
    declaredShape: declared.declaredShape,
    sourceKind: declared.sourceKind,
    entries,
    evidenceSurfaces,
    gaps: sortGaps(gaps),
  };
}

function roleForRepoPath(relative) {
  const top = relative.split('/')[0];
  if (top === 'docs' || relative.endsWith('.md')) return 'topic';
  return 'module';
}

/** Inventory a repository root with simple textual fan-in counts. */
export async function scanRepo(rootArg) {
  const root = await assertSafeRoot(rootArg);
  const declared = await detectShape(root);
  if (declared.shape !== 'repo') {
    throw new Error(`scanRepo: root declares shape ${declared.shape}, expected repo`);
  }

  const files = [];
  const gaps = [];
  async function walk(dir, prefix) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue;
      if (!prefix && PLANNER_MARKERS.has(entry.name)) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(abs, relative);
      else if (entry.isFile() && INVENTORY_EXT.has(path.extname(entry.name).toLowerCase())) {
        files.push({ relative, abs });
      } else if (!entry.isFile() && !entry.isDirectory()) {
        gaps.push(gap('skipped', relative, 'unsupported file type'));
      }
    }
  }
  await walk(root, '');
  files.sort((a, b) => compareText(a.relative, b.relative));

  const texts = new Map();
  for (const file of files) {
    const { text, truncated, fingerprint } = await readCapped(file.abs);
    if (truncated) {
      gaps.push(gap('truncated', file.relative, `file exceeds ${MAX_INPUT_BYTES} bytes`));
    }
    texts.set(file.relative, { text, fingerprint });
  }

  const entries = files.map((file, index) => {
    const basename = path.basename(file.relative);
    const stem = basename.slice(0, basename.length - path.extname(basename).length);
    const tokens = [file.relative, basename, stem].filter(Boolean);
    let fanIn = 0;
    for (const [other, content] of texts) {
      if (other === file.relative) continue;
      if (tokens.some((token) => content.text.includes(token))) fanIn += 1;
    }
    return {
      id: slug(stem || `file-${index + 1}`),
      path: file.relative,
      role: roleForRepoPath(file.relative),
      evidenceSurface: REPO_SURFACE,
      fingerprint: texts.get(file.relative).fingerprint,
      fanIn,
    };
  });
  dedupeIds(entries);

  return {
    version: SCAN_VERSION,
    shape: 'repo',
    declaredShape: declared.declaredShape,
    sourceKind: declared.sourceKind,
    entries,
    evidenceSurfaces: [REPO_SURFACE],
    gaps: sortGaps(gaps),
  };
}
