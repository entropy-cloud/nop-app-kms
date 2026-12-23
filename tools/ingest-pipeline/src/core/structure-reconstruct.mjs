// src/core/structure-reconstruct.mjs — one AI outline reconstruction contract for
// S0's PDF front pages and a flat markdown-native source.
//
// The prompt is shared (prompts/s0-outline-reconstruct.md); the page model is not.
// A PDF reconstructs physical page numbers, a markdown source has none, so the
// validator is parameterized by page mode and the prompt receives a page hint:
//
//   validateReconstructedEntries(raw, {pageMode: 'pdf', pageCount})  clamp + sort by page
//   validateReconstructedEntries(raw, {pageMode: 'none'})            document order, page: null
//
// The markdown path never touches outline.yaml: the heading outline stays
// canonical (resume validation and S4's regeneration depend on it) and the AI
// outline lands in outline.ai.yaml, which S1 consumes for its classification
// stats. A provider error, an empty or malformed answer, or an unreadable
// existing outline.ai.yaml all degrade to the heading outline and record a
// decision instead of writing an empty AI outline.
//
// Flatness is a family question first: spreadsheet and presentation sources are
// never flat. Only a prose source whose heading outline is shorter than
// pipeline.structure.flat-min-entries is reconstructed.

import path from 'node:path';
import { readFile, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';

import { pageText } from './pdfio.mjs';
import { loadPrompt, renderSegments } from './prompts.mjs';
import { readYamlFile, writeYamlFile } from '../config.mjs';
import {
  AI_MARKDOWN_OUTLINE_SOURCE,
  CONVERSION_WORKDIR_LAYOUT,
  PAGE_MODEL_NONE,
} from './conversion-workdir.mjs';
import { FORMAT_FAMILY } from './source-adapter.mjs';
import { STAGES, shortStage } from './state.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

/** Default minimum heading-outline size below which a prose source is flat. */
export const FLAT_MIN_ENTRIES = 3;

/** Outline provenance written to outline.ai.yaml (never to outline.yaml). */
export const RECONSTRUCT_OUTLINE_SOURCE = AI_MARKDOWN_OUTLINE_SOURCE;

/** The structure-source enum S0 routes on; `structureSourceAllowsReconstruction` is total over it. */
export const STRUCTURE_SOURCES = Object.freeze(['outline', 'auto', 'toc-regex', 'ai-reconstruct']);

/** Page hints handed to the shared reconstruction prompt by both call sites. */
export const PAGE_HINTS = Object.freeze({
  pdf: 'page numbers are authoritative; order by page',
  none: 'no page numbers; list sections in document order',
});

/** Closed reason vocabulary of one reconstruction preparation. */
export const RECONSTRUCT_REASONS = Object.freeze([
  'reconstructed',
  'ai-outline-valid',
  'invalid-ai-outline-quarantined',
  'invalid-ai-outline-kept',
  'not-flat',
  'until-before-s1',
  'structure-source-outline',
  'provider-error',
  'empty-answer',
  'malformed-answer',
]);

/** Parse a model answer as YAML, tolerating a fence and returning null on junk. */
export function parseOutlineYaml(text) {
  const trimmed = String(text ?? '').trim();
  const fenced = trimmed.match(/```ya?ml\s*\n([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : trimmed.replace(/^```ya?ml\s*\n?/, '').replace(/```\s*$/, '');
  try {
    return yaml.load(raw);
  } catch {
    return null;
  }
}

/** Outline stats in S0's schema; a page-less outline counts every entry as unresolved. */
export function outlineStats(entries) {
  const list = Array.isArray(entries) ? entries : [];
  return {
    entries: list.length,
    'max-depth': list.reduce((max, entry) => Math.max(max, Number(entry?.depth) || 0), 0),
    'unresolved-pages': list.filter((entry) => entry?.page === null || entry?.page === undefined).length,
  };
}

/** `pipeline.structure.flat-min-entries`, falling back to the shipped default. */
export function flatMinEntries(config = {}) {
  const raw = config?.pipeline?.structure?.['flat-min-entries'];
  const value = Number(raw ?? FLAT_MIN_ENTRIES);
  return Number.isFinite(value) && value >= 0 ? value : FLAT_MIN_ENTRIES;
}

/**
 * Whether one source is flat (its structure needs reconstruction).
 *
 * Family exclusion comes first: a spreadsheet or presentation source is never
 * flat, whatever its heading count. Only the prose family is judged, by
 * `entries.length < pipeline.structure.flat-min-entries`.
 */
export function isFlatSource({ format, entries, config } = {}) {
  const family = FORMAT_FAMILY[format];
  if (family === 'spreadsheet' || family === 'presentation') return false;
  if (family !== 'prose') return false;
  const count = Array.isArray(entries) ? entries.length : 0;
  return count < flatMinEntries(config);
}

/**
 * Whether `pipeline.structure.source` lets a markdown source reconstruct.
 *
 * Total over STRUCTURE_SOURCES: `outline` never reconstructs (PDF outline only)
 * and `toc-regex` never reconstructs (it has no markdown meaning); `auto` and
 * `ai-reconstruct` do. An unknown value behaves like S0's default (`outline`).
 */
export function structureSourceAllowsReconstruction(source = 'outline') {
  switch (source) {
    case 'outline':
      return false;
    case 'toc-regex':
      return false;
    case 'auto':
      return true;
    case 'ai-reconstruct':
      return true;
    default:
      return false;
  }
}

/** Whether the effective `--until` still reaches S1 (null = a default full run). */
export function untilReachesS1(until) {
  if (until === null || until === undefined || until === '') return true;
  const stage = shortStage(String(until));
  if (!stage) return true;
  return STAGES.indexOf(stage) >= STAGES.indexOf('S1-classify');
}

/**
 * Sample the head of a markdown document as `--- section N ---` labelled blocks.
 *
 * Exactly `sections` windows of `charsPerSection` characters are taken from the
 * first `sections * charsPerSection` characters, so a long document costs the
 * same prompt as its configured window and the tail is never sent. Empty windows
 * (a short document) are dropped; the numbering keeps the window position.
 */
export function markdownSectionsText(text, { sections = 10, charsPerSection = 1500 } = {}) {
  const count = Math.max(0, Math.floor(Number(sections) || 0));
  const perSection = Math.max(1, Math.floor(Number(charsPerSection) || 0));
  if (count === 0) return '';
  const source = String(text ?? '');
  const blocks = [];
  for (let index = 0; index < count; index += 1) {
    const chunk = source.slice(index * perSection, (index + 1) * perSection);
    if (chunk.trim() === '') continue;
    blocks.push(`--- section ${index + 1} ---\n${chunk}`);
  }
  return blocks.join('\n\n');
}

function dedupeByTitleAndPage(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    const key = `${String(entry.title).toLowerCase()}\u0000${entry.page}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function dedupeByTitle(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    const key = String(entry.title).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/**
 * Validate AI-reconstructed entries against the page model of the source.
 *
 * Both modes share the title rule (trimmed, at least 3 characters) and the depth
 * clamp (1..6). `pageMode: 'pdf'` keeps S0's original behavior: a non-finite page
 * drops the entry, a finite one is rounded and clamped to `pageCount`, entries
 * sort by page then depth, and duplicates collapse on title+page. `pageMode:
 * 'none'` is the page-less source: no entry is dropped for a missing page, every
 * `page` is null, document order is preserved (the model's order is the only
 * order) and duplicates collapse on title alone.
 */
export function validateReconstructedEntries(raw, { pageMode = 'pdf', pageCount = 0 } = {}) {
  if (pageMode !== 'pdf' && pageMode !== 'none') {
    throw new Error(`unknown page mode: ${String(pageMode)} (expected pdf or none)`);
  }
  const clean = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const title = String(entry?.title || '').trim();
    if (title.length < 3) continue;
    const depth = Math.min(Math.max(1, Number(entry?.depth) || 1), 6);
    if (pageMode === 'none') {
      clean.push({ title, depth, page: null });
      continue;
    }
    let page = Number(entry?.page);
    if (!Number.isFinite(page)) continue;
    page = Math.min(Math.max(1, Math.round(page)), pageCount);
    clean.push({ title, depth, page });
  }
  if (pageMode === 'none') return dedupeByTitle(clean);
  clean.sort((left, right) => left.page - right.page || left.depth - right.depth);
  return dedupeByTitleAndPage(clean);
}

/** Labelled page text for S0's PDF reconstruction (`--- page N ---` blocks). */
export async function frontPagesText(doc, nPages, count, capPerPage) {
  const parts = [];
  for (let page = 1; page <= Math.min(count, nPages); page += 1) {
    const text = await pageText(doc, page, { maxChars: capPerPage });
    parts.push(`--- page ${page} ---\n${text}`);
  }
  return parts.join('\n\n');
}

/**
 * Reconstruct a page-less outline from a markdown source.
 *
 * Resolves to `{entries, source, reason}` and never throws for a provider or an
 * answer problem: a provider error, an unparsable answer, a missing entries list
 * and an empty validated list all return zero entries with their reason, so the
 * caller keeps the heading outline in charge.
 */
export async function reconstructOutlineFromMarkdown({ ctx, md } = {}) {
  const structure = ctx?.config?.pipeline?.structure || {};
  const sections = Number(structure['reconstruct-first-pages'] ?? 10);
  const charsPerSection = Number(structure['reconstruct-page-chars'] ?? 1500);
  const prompt = await loadPrompt(ctx.promptsDir, 's0-outline-reconstruct');
  const rendered = renderSegments(prompt, {
    target: ctx.target,
    page_hint: PAGE_HINTS.none,
    front_pages: markdownSectionsText(md, { sections, charsPerSection }),
  });

  let completion;
  try {
    completion = await ctx.complete('summarizer', rendered);
  } catch (error) {
    ctx.log?.(`S0 structure: reconstruction provider failed (${error?.message ?? error})`);
    return { entries: [], source: RECONSTRUCT_OUTLINE_SOURCE, reason: 'provider-error' };
  }

  const parsed = parseOutlineYaml(completion?.text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.entries)) {
    return { entries: [], source: RECONSTRUCT_OUTLINE_SOURCE, reason: 'malformed-answer' };
  }
  const entries = validateReconstructedEntries(parsed.entries, { pageMode: 'none' });
  return {
    entries,
    source: RECONSTRUCT_OUTLINE_SOURCE,
    reason: entries.length > 0 ? 'reconstructed' : 'empty-answer',
  };
}

/** One outline.ai.yaml document: the outline schema with a page-less AI provenance. */
export function aiOutlineDocument({ entries, target = 'md', source } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  return {
    target,
    source,
    'outline-source': RECONSTRUCT_OUTLINE_SOURCE,
    'total-pages': 0,
    'page-model': PAGE_MODEL_NONE,
    entries: list,
    stats: outlineStats(list),
  };
}

/** The outline.ai.yaml schema check: an entries array plus a stats object. */
export function isValidAiOutline(doc) {
  return doc !== null
    && typeof doc === 'object'
    && !Array.isArray(doc)
    && Array.isArray(doc.entries)
    && doc.stats !== null
    && typeof doc.stats === 'object'
    && !Array.isArray(doc.stats);
}

/**
 * Read outline.ai.yaml.
 *
 * Resolves to `{status: 'absent'}` (no file), `{status: 'valid', outline}` or
 * `{status: 'invalid', reason}` for an unreadable, unparseable or schema-invalid
 * file; callers that must guarantee S1 reads a valid file quarantine the invalid
 * one first.
 */
export async function readAiOutline(outDir) {
  const file = path.join(outDir, CONVERSION_WORKDIR_LAYOUT.outlineAi);
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { status: 'absent', file: null };
    return { status: 'invalid', file, outline: null, reason: String(error?.code ?? 'unreadable') };
  }
  const outline = parseOutlineYaml(text);
  if (!isValidAiOutline(outline)) return { status: 'invalid', file, outline: null, reason: 'schema' };
  return { status: 'valid', file, outline };
}

/** Move an invalid outline.ai.yaml to outline.ai.yaml.invalid (a previous quarantine is replaced). */
export async function quarantineAiOutline({ outDir, log = () => {} } = {}) {
  const from = path.join(outDir, CONVERSION_WORKDIR_LAYOUT.outlineAi);
  const to = path.join(outDir, CONVERSION_WORKDIR_LAYOUT.outlineAiInvalid);
  await rm(to, { force: true });
  await rename(from, to);
  log(`S0 structure: quarantined invalid ${CONVERSION_WORKDIR_LAYOUT.outlineAi} -> ${CONVERSION_WORKDIR_LAYOUT.outlineAiInvalid}`);
  return to;
}

async function readHeadingOutline(outDir) {
  try {
    return await readYamlFile(path.join(outDir, CONVERSION_WORKDIR_LAYOUT.outline));
  } catch {
    return null;
  }
}

/**
 * Ensure outline.ai.yaml is valid or absent and reconstruct it for a flat source.
 *
 * Runs on both adapter branches (fresh and prepared/resume), before the stage plan
 * is written, and records decisions/structure-reconstruct.yaml for every outcome:
 * a valid existing file is kept, an invalid one is quarantined, and a flat prose
 * source below the structure-source and until gates is reconstructed. `until` is
 * the effective stop stage (null = a default run that reaches S1).
 */
export async function prepareAiOutline({ ctx, format, until = null } = {}) {
  const outDir = ctx.outDir;
  const outline = await readHeadingOutline(outDir);
  const entries = Array.isArray(outline?.entries) ? outline.entries : [];
  const structureSource = ctx.config?.pipeline?.structure?.source || 'outline';
  const detail = {
    format,
    family: FORMAT_FAMILY[format] ?? null,
    'outline-entries': entries.length,
    'flat-min-entries': flatMinEntries(ctx.config),
    flat: isFlatSource({ format, entries, config: ctx.config }),
    'structure-source': structureSource,
    until: until ?? null,
    action: null,
    reason: null,
  };
  const finish = async (result, action, reason, extra = {}) => {
    detail.action = action;
    detail.reason = reason;
    Object.assign(detail, extra);
    if (ctx.decision) {
      await ctx.decision('structure-reconstruct', {
        stage: 'S0-structure-source',
        kind: 'structure-reconstruct',
        detail,
      });
    }
    return result;
  };

  const existing = await readAiOutline(outDir);
  if (existing.status === 'valid') {
    return finish(
      { status: 'present', outline: existing.outline, reason: 'ai-outline-valid' },
      'keep',
      'ai-outline-valid',
      { 'ai-entries': existing.outline.entries.length },
    );
  }
  if (existing.status === 'invalid') {
    try {
      await quarantineAiOutline({ outDir, log: ctx.log ?? (() => {}) });
      ctx.log?.('S0 structure: invalid outline.ai.yaml quarantined - heading outline stays in charge');
      return finish({ status: 'quarantined', outline: null, reason: 'invalid-ai-outline-quarantined' }, 'quarantine', 'invalid-ai-outline-quarantined');
    } catch (error) {
      ctx.log?.(`S0 structure: invalid outline.ai.yaml could not be quarantined (${error?.code ?? 'error'}) - heading outline stays in charge`);
      return finish({ status: 'kept', outline: null, reason: 'invalid-ai-outline-kept' }, 'quarantine-failed', 'invalid-ai-outline-kept');
    }
  }

  if (!detail.flat) {
    return finish({ status: 'skipped', outline: null, reason: 'not-flat' }, 'skip', 'not-flat');
  }
  if (!untilReachesS1(until)) {
    return finish({ status: 'skipped', outline: null, reason: 'until-before-s1' }, 'skip', 'until-before-s1');
  }
  if (!structureSourceAllowsReconstruction(structureSource)) {
    return finish({ status: 'skipped', outline: null, reason: 'structure-source-outline' }, 'skip', 'structure-source-outline');
  }

  const md = await readFile(path.join(outDir, CONVERSION_WORKDIR_LAYOUT.fullMd), 'utf8');
  const reconstructed = await reconstructOutlineFromMarkdown({ ctx, md });
  if (reconstructed.entries.length === 0) {
    ctx.log?.(`S0 structure: markdown reconstruction degraded (${reconstructed.reason}) - heading outline stays in charge`);
    return finish({ status: 'degraded', outline: null, reason: reconstructed.reason }, 'reconstruct', reconstructed.reason);
  }

  const aiOutline = aiOutlineDocument({
    entries: reconstructed.entries,
    target: outline?.target ?? 'md',
    source: path.basename(String(ctx.input ?? '')),
  });
  await writeYamlFile(path.join(outDir, CONVERSION_WORKDIR_LAYOUT.outlineAi), aiOutline);
  ctx.log?.(`S0 structure: reconstructed ${aiOutline.entries.length} AI outline entr(ies) -> ${CONVERSION_WORKDIR_LAYOUT.outlineAi} (outline.yaml stays heading-canonical)`);
  return finish(
    { status: 'reconstructed', outline: aiOutline, reason: 'reconstructed' },
    'reconstruct',
    'reconstructed',
    { 'ai-entries': aiOutline.entries.length, 'ai-max-depth': aiOutline.stats['max-depth'] },
  );
}
