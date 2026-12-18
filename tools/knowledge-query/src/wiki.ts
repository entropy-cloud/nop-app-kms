// src/wiki.ts — library-scoped, read-only projection of PUBLISHED wiki pages.
//
// A library's wiki artifacts live at `<corpusRoot>/wiki/<target>/` (design §Artifact
// Layout). This module is the single read seam for the canonical wiki operations and
// the MCP wiki tools. It never writes, never indexes, and never generates: drafts,
// `under_review/`, and any path outside this library's corpus root are refused.
//
// Trust is authoritative in `wiki-state.yaml`; page files are only read for records
// whose trust is exactly `published`. A locked page path must be a relative `.md`
// path under that wiki dir's `pages/` tree — the same rule the indexer enforces in
// chunk.ts. `wikiKey` is the stable identity of a page across rebuilds, so a lookup
// can distinguish `not-found` from `unpublished` without guessing a neighbouring path.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load(text: string): unknown };

export const WIKI_STATE_FILE = 'wiki-state.yaml';
export const WIKI_PUBLISHED = 'published';

export interface WikiPageBean {
  /** sha256(`${target}\0${pagePath}`) — stable across rebuilds and runs. */
  key: string;
  target: string;
  /** locked relative path from wiki-state.yaml, e.g. `pages/overview.md`. */
  page: string;
  title: string;
  text: string;
  trust: 'published';
  sourceKernel: string;
  compileKey: string;
  publishRunId: string;
  /** first anchor belonging to this target; null when the page carries none. */
  sourceUri: string | null;
}

export interface WikiStatus {
  /** number of readable published pages in this library. */
  pageCount: number;
  /** counts by recorded trust value (published/reviewed/draft/conflict/stale/...). */
  trustDistribution: Record<string, number>;
  compileKey: string;
  sourceKernel: string;
  /** per-target detail in stable lexical order. */
  targets: { target: string; compileKey: string; sourceKernel: string; pageCount: number }[];
  /** index-backed wiki chunk count, only when a store handle is supplied. */
  indexedChunks: number | null;
}

export interface WikiSkip {
  target: string;
  page: string;
  reason: string;
}

interface WikiStateFile {
  file: string;
  target: string;
  wikiDir: string;
}

function lockedPagePath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !value.endsWith('.md') ||
    path.isAbsolute(value) ||
    value.includes('\\')
  )
    return false;
  return value.split('/').every((segment) => segment && segment !== '.' && segment !== '..');
}

function lockedTargetPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value || path.isAbsolute(value) || value.includes('\\'))
    return false;
  return value.split('/').every((segment) => segment && segment !== '.' && segment !== '..');
}

/** Lexical, deterministic key: the identity of one locked page inside one target. */
export function wikiKey(target: string, pagePath: string): string {
  return createHash('sha256')
    .update(`${String(target)}\u0000${String(pagePath)}`, 'utf8')
    .digest('hex');
}

/** Resolve `<corpusRoot>/wiki` recursively, refusing symlinks and paths that escape it. */
function wikiStateFiles(corpusRoot: string): WikiStateFile[] {
  const wikiRoot = path.resolve(corpusRoot, 'wiki');
  const out: WikiStateFile[] = [];
  const walk = (dir: string) => {
    let entries: any[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue; // no cross-library symlink escape
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name === WIKI_STATE_FILE) {
        const wikiDir = path.dirname(full);
        const rel = path.relative(wikiRoot, wikiDir);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !lockedTargetPath(rel))
          continue;
        out.push({ file: full, target: rel.split(path.sep).join('/'), wikiDir });
      }
    }
  };
  walk(wikiRoot);
  return out.sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));
}

function readState(file: string): any | null {
  try {
    return yaml.load(readFileSync(file, 'utf8')) as any;
  } catch {
    return null; // an unreadable state is an empty library, never an exception
  }
}

function stateRecords(state: any): any[] {
  return Array.isArray(state?.pages) ? state.pages : [];
}

function anchorsIn(markdown: string, target: string): string[] {
  return [...String(markdown ?? '').matchAll(/analyzed:\/\/[^\s`)\]]+/g)]
    .map((m) => m[0])
    .filter((uri) => uri.startsWith(`analyzed://${target}/`)); // no cross-doc anchors
}

function buildPage(
  stateFile: WikiStateFile,
  state: any,
  record: any,
  markdown: string,
): WikiPageBean {
  const page = String(record.path);
  const lineage = Array.isArray(state?.lineage) ? state.lineage : [];
  const publishedBy = lineage.find((entry: any) => entry?.page === page);
  const heading = /^#\s+(.+)$/m.exec(markdown);
  return {
    key: wikiKey(stateFile.target, page),
    target: stateFile.target,
    page,
    title: (heading?.[1] || path.basename(page, '.md')).trim(),
    text: markdown,
    trust: WIKI_PUBLISHED,
    sourceKernel: String(state?.sourceKernel ?? ''),
    compileKey: String(state?.compileKey ?? ''),
    publishRunId: String(publishedBy?.publishRunId ?? ''),
    sourceUri: anchorsIn(markdown, stateFile.target)[0] ?? null,
  };
}

/**
 * Read published pages only. Drafts/reviewed records, unsafe paths, symlinked files,
 * missing files, and any path outside `<wikiDir>/pages/` are refused via `onSkip`
 * and never returned. `target` narrows to one wiki target inside this corpus.
 */
export function loadWikiPages(
  corpusRoot: string,
  { target, onSkip }: { target?: string; onSkip?: (skip: WikiSkip) => void } = {},
): WikiPageBean[] {
  const pages: WikiPageBean[] = [];
  for (const stateFile of wikiStateFiles(corpusRoot)) {
    if (target && stateFile.target !== target) continue;
    const state = readState(stateFile.file);
    if (!state) continue;
    for (const record of stateRecords(state)) {
      const page = String(record?.path ?? '');
      const refuse = (reason: string) => onSkip?.({ target: stateFile.target, page, reason });
      if (record?.trust !== WIKI_PUBLISHED) {
        refuse('unpublished');
        continue;
      }
      if (!lockedPagePath(page)) {
        refuse('unsafe page path');
        continue;
      }
      const file = path.join(stateFile.wikiDir, ...page.split('/'));
      const pagesRoot = path.join(stateFile.wikiDir, 'pages') + path.sep;
      if (!path.resolve(file).startsWith(pagesRoot)) {
        refuse('wiki page escapes pages/');
        continue;
      }
      try {
        if (!lstatSync(file).isFile()) {
          refuse('not a regular file');
          continue;
        }
      } catch {
        refuse('page file missing');
        continue;
      }
      let markdown: string;
      try {
        markdown = readFileSync(file, 'utf8');
      } catch {
        refuse('unreadable page');
        continue;
      }
      pages.push(buildPage(stateFile, state, record, markdown));
    }
  }
  return pages.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export type WikiLookup =
  | { status: 'ok'; page: WikiPageBean }
  | {
      status: 'not-found' | 'unpublished';
      reason: string;
      target: string;
      page: string;
      trust?: string;
    };

/** Deterministic lookup by stable key. A draft with the same key is explicitly
 *  `unpublished` — the caller can tell "hidden page" from "no such page". */
export function lookupWikiKey(corpusRoot: string, key: string): WikiLookup {
  const wanted = String(key ?? '');
  if (!wanted) return { status: 'not-found', reason: 'missing key', target: '', page: '' };
  for (const stateFile of wikiStateFiles(corpusRoot)) {
    const state = readState(stateFile.file);
    if (!state) continue;
    // stable order: record order is file order, keys are unique per target+path
    for (const record of stateRecords(state)) {
      const page = String(record?.path ?? '');
      if (wikiKey(stateFile.target, page) !== wanted) continue;
      if (record?.trust === WIKI_PUBLISHED) {
        const found = loadWikiPages(corpusRoot, { target: stateFile.target }).find(
          (p) => p.page === page,
        );
        if (found) return { status: 'ok', page: found };
        return {
          status: 'unpublished',
          reason: 'published record has no readable page',
          target: stateFile.target,
          page,
          trust: WIKI_PUBLISHED,
        };
      }
      return {
        status: 'unpublished',
        reason: 'page is not published',
        target: stateFile.target,
        page,
        trust: String(record?.trust ?? ''),
      };
    }
  }
  return { status: 'not-found', reason: 'no wiki page has this key', target: '', page: '' };
}

/** Lookup by locked `target` + page path, with the same explicit reasons as `lookupWikiKey`. */
export function lookupWikiPage(corpusRoot: string, target: string, pagePath: string): WikiLookup {
  const targetId = String(target ?? '');
  const page = String(pagePath ?? '');
  if (!lockedTargetPath(targetId) || !lockedPagePath(page))
    return { status: 'not-found', reason: 'invalid target or page path', target: targetId, page };
  for (const stateFile of wikiStateFiles(corpusRoot)) {
    if (stateFile.target !== targetId) continue;
    const state = readState(stateFile.file);
    if (!state) continue;
    for (const record of stateRecords(state)) {
      if (String(record?.path ?? '') !== page) continue;
      if (record?.trust !== WIKI_PUBLISHED)
        return {
          status: 'unpublished',
          reason: 'page is not published',
          target: targetId,
          page,
          trust: String(record?.trust ?? ''),
        };
      const found = loadWikiPages(corpusRoot, { target: targetId }).find((p) => p.page === page);
      return found
        ? { status: 'ok', page: found }
        : {
            status: 'unpublished',
            reason: 'published record has no readable page',
            target: targetId,
            page,
            trust: WIKI_PUBLISHED,
          };
    }
  }
  return {
    status: 'not-found',
    reason: 'no such wiki page in this library',
    target: targetId,
    page,
  };
}

function indexedWikiChunks(store: unknown): number | null {
  const prepare = (store as any)?.db?.prepare;
  if (typeof prepare !== 'function') return null;
  try {
    const row = (store as any).db
      .prepare("SELECT COUNT(*) AS n FROM chunks WHERE kind = 'wiki'")
      .get();
    return Number(row?.n ?? 0);
  } catch {
    return null;
  }
}

/**
 * Status of the library's published wiki state. Trust distribution counts recorded
 * trust values (so drafts are visible as a count but never as readable pages);
 * `pageCount` counts only pages that are actually readable. `compileKey` and
 * `sourceKernel` come from the first wiki target in stable order; per-target values
 * are in `targets`. `store` is optional and only adds an index-backed chunk count.
 */
export function wikiStatus(corpusRoot: string, store?: unknown): WikiStatus {
  const files = wikiStateFiles(corpusRoot);
  const trustDistribution: Record<string, number> = {};
  const targetDetails: WikiStatus['targets'] = [];
  let compileKey = '';
  let sourceKernel = '';
  for (const stateFile of files) {
    const state = readState(stateFile.file);
    if (!state) continue;
    let published = 0;
    for (const record of stateRecords(state)) {
      const trust = String(record?.trust ?? 'unknown');
      trustDistribution[trust] = (trustDistribution[trust] ?? 0) + 1;
      if (trust === WIKI_PUBLISHED && lockedPagePath(record?.path)) published += 1;
    }
    const key = String(state?.compileKey ?? '');
    const kernel = String(state?.sourceKernel ?? '');
    if (!compileKey && key) compileKey = key;
    if (!sourceKernel && kernel) sourceKernel = kernel;
    targetDetails.push({
      target: stateFile.target,
      compileKey: key,
      sourceKernel: kernel,
      pageCount: published,
    });
  }
  return {
    pageCount: loadWikiPages(corpusRoot).length,
    trustDistribution,
    compileKey,
    sourceKernel,
    targets: targetDetails,
    indexedChunks: indexedWikiChunks(store),
  };
}
