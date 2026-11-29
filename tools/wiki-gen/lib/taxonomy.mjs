// lib/taxonomy.mjs — validate an operator-authored subdomains.yaml for the
// semantic planner. Pure read + validation: no writes to the source root, no
// model call, no dependency outside the wiki-gen lib. The taxonomy locks page
// identity by SOURCE path, so regrouping chapters never renames unrelated pages.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isLockedPagePath, isPlainObject, ROLES } from './schema.mjs';
import { serializeScan } from './scan.mjs';
import { parseYaml } from './yaml.mjs';

export const TAXONOMY_VERSION = 1;
export const TAXONOMY_FILE = 'subdomains.yaml';
const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function sourcePath(value, label) {
  if (!nonEmpty(value) || /[\0\\]/.test(value)) {
    throw new Error(`${label}: expected a relative source path`);
  }
  if (value.startsWith('/') || value.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`${label}: unsafe source path ${value}`);
  }
  return value.trim();
}

function stringList(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !nonEmpty(item))) {
    throw new Error(`${label}: expected a list of non-empty strings`);
  }
  return value.map((item) => item.trim());
}

/**
 * Deterministic fingerprint of the whole taxonomy (canonical JSON, sorted keys).
 * Feeds the PLAN sourceKernel so a regroup changes compile state without
 * changing locked page paths.
 */
export function taxonomyFingerprint(taxonomy) {
  return sha256(serializeScan(taxonomy ?? {}));
}

/**
 * Read and validate `<path>` as a versioned taxonomy. Returns a normalized
 * structure with every field present: `{version, subdomains:[{id, title,
 * quickstart, chapters:[{title, pages:[{path, title, role, pagePath,
 * instructions, relatedPages, evidenceSurface}]}]}]}`.
 */
export async function loadSubdomains(filePath) {
  if (!nonEmpty(filePath)) throw new Error('loadSubdomains: a config path is required');
  const text = await readFile(filePath, 'utf8');
  const doc = parseYaml(text);
  if (!isPlainObject(doc)) throw new Error(`${TAXONOMY_FILE}: expected a mapping`);
  if (doc.version !== TAXONOMY_VERSION) {
    throw new Error(`${TAXONOMY_FILE}: version must be ${TAXONOMY_VERSION}`);
  }
  if (!Array.isArray(doc.subdomains) || doc.subdomains.length === 0) {
    throw new Error(`${TAXONOMY_FILE}: subdomains must be a non-empty list`);
  }

  const seenSubdomains = new Set();
  const seenSources = new Set();
  const seenPagePaths = new Set();
  const subdomains = doc.subdomains.map((raw, subIndex) => {
    const at = `subdomains[${subIndex}]`;
    if (!isPlainObject(raw)) throw new Error(`${TAXONOMY_FILE}: ${at} must be a mapping`);
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!SAFE_ID.test(id)) throw new Error(`${TAXONOMY_FILE}: ${at}.id must be a safe lowercase id`);
    if (seenSubdomains.has(id)) throw new Error(`${TAXONOMY_FILE}: duplicate subdomain id ${id}`);
    seenSubdomains.add(id);
    if (!nonEmpty(raw.title)) throw new Error(`${TAXONOMY_FILE}: ${at}.title is required`);
    if (!Array.isArray(raw.chapters) || raw.chapters.length === 0) {
      throw new Error(`${TAXONOMY_FILE}: ${at}.chapters must be a non-empty list`);
    }
    if (raw.quickstart !== undefined && !nonEmpty(raw.quickstart)) {
      throw new Error(`${TAXONOMY_FILE}: ${at}.quickstart must be a non-empty string`);
    }

    const chapters = raw.chapters.map((chapterRaw, chapterIndex) => {
      const chapterAt = `${at}.chapters[${chapterIndex}]`;
      if (!isPlainObject(chapterRaw)) throw new Error(`${TAXONOMY_FILE}: ${chapterAt} must be a mapping`);
      if (!nonEmpty(chapterRaw.title)) throw new Error(`${TAXONOMY_FILE}: ${chapterAt}.title is required`);
      if (!Array.isArray(chapterRaw.pages)) throw new Error(`${TAXONOMY_FILE}: ${chapterAt}.pages must be a list`);
      const pages = chapterRaw.pages.map((pageRaw, pageIndex) => {
        const pageAt = `${chapterAt}.pages[${pageIndex}]`;
        if (!isPlainObject(pageRaw)) throw new Error(`${TAXONOMY_FILE}: ${pageAt} must be a mapping`);
        const path = sourcePath(pageRaw.path, `${pageAt}.path`);
        if (seenSources.has(path)) throw new Error(`${TAXONOMY_FILE}: duplicate source path ${path}`);
        seenSources.add(path);
        if (!nonEmpty(pageRaw.title)) throw new Error(`${TAXONOMY_FILE}: ${pageAt}.title is required`);
        const role = pageRaw.role === undefined ? null : String(pageRaw.role).trim();
        if (role !== null && !ROLES.includes(role)) {
          throw new Error(`${TAXONOMY_FILE}: ${pageAt}.role must be one of ${ROLES.join('|')}`);
        }
        const pagePath = pageRaw.pagePath === undefined ? null : String(pageRaw.pagePath).trim();
        if (pagePath !== null && !isLockedPagePath(pagePath)) {
          throw new Error(`${TAXONOMY_FILE}: ${pageAt}.pagePath must be a locked .md page path`);
        }
        if (pagePath !== null) {
          if (seenPagePaths.has(pagePath)) throw new Error(`${TAXONOMY_FILE}: duplicate page path ${pagePath}`);
          seenPagePaths.add(pagePath);
        }
        const relatedPages = stringList(pageRaw.relatedPages, `${pageAt}.relatedPages`);
        for (const related of relatedPages) {
          if (!isLockedPagePath(related)) {
            throw new Error(`${TAXONOMY_FILE}: ${pageAt}.relatedPages entry must be a locked .md page path`);
          }
        }
        const evidenceSurface = pageRaw.evidenceSurface === undefined
          ? null
          : String(pageRaw.evidenceSurface).trim();
        if (evidenceSurface !== null && !evidenceSurface) {
          throw new Error(`${TAXONOMY_FILE}: ${pageAt}.evidenceSurface must be a non-empty string`);
        }
        let instructions = null;
        if (pageRaw.instructions !== undefined) {
          if (!nonEmpty(pageRaw.instructions)) {
            throw new Error(`${TAXONOMY_FILE}: ${pageAt}.instructions must be a non-empty string`);
          }
          instructions = pageRaw.instructions.trim();
        }
        return {
          path,
          title: pageRaw.title.trim(),
          role,
          pagePath,
          instructions,
          relatedPages,
          evidenceSurface,
        };
      });
      return { title: chapterRaw.title.trim(), pages };
    });

    const quickstart = raw.quickstart === undefined ? null : raw.quickstart.trim();
    return { id, title: raw.title.trim(), quickstart, chapters };
  });

  return { version: TAXONOMY_VERSION, subdomains };
}

/** All configured pages in declaration order, paired with their subdomain/chapter. */
export function taxonomyPages(taxonomy) {
  const out = [];
  for (const subdomain of taxonomy?.subdomains ?? []) {
    for (const chapter of subdomain.chapters ?? []) {
      for (const page of chapter.pages ?? []) {
        out.push({ page, subdomain, chapter });
      }
    }
  }
  return out;
}
