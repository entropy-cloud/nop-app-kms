// src/chunk.ts — chapters to chunks (design S3): a chapter is the parent chunk
// (outline-driven, never re-split by headings); chapters above max-chunk-chars are
// recursively sub-chunked with separator preference and 10% character overlap; textified
// image content becomes dedicated kind='image-text' sub-chunks linked back to their
// chapter + image seq. All meta (doc/class/pages/breadcrumb) is inherited by sub-chunks.

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readYamlFile } from './config.ts';
import { mapPool } from './pool.ts';
import { lintClaims, loadClaims } from './claims.ts';
import { parseEvidenceUri, resolveEvidenceUri } from './evidence.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

// Separator preference for oversized chapters. Zero-width lookbehind regexes split
// AFTER sentence terminators without consuming any character, so rejoining pieces with
// '' reproduces the source byte-for-byte. English relies on whitespace after the stop;
// CJK stops can be followed directly by the next sentence.
const SENTENCE_BOUNDARY = /(?<=[.!?。！？；;])(?=\s|$)|(?<=[。！？；;])(?=[^\s])/g;
const SEPARATORS: (string | RegExp)[] = ['\n## ', '\n\n', '\n', SENTENCE_BOUNDARY, ', ', ' '];

export interface MarkdownSection {
  text: string;
  path: string[]; // ancestor headings, excluding the chapter title when it is the root
}

/** Split a chapter body on markdown headings, keeping the full heading path per section. */
export function markdownSections(body: string, chapterTitle?: string): MarkdownSection[] {
  const lines = body.split('\n');
  const stack: { level: number; title: string }[] = [];
  const sections: MarkdownSection[] = [];
  let current: string[] = [];
  let path: string[] = [];
  const flush = () => {
    if (current.join('\n').trim() !== '')
      sections.push({ text: current.join('\n'), path: [...path] });
    current = [];
  };
  for (const line of lines) {
    const m = /^(#{1,6})\s+(.+)$/.exec(line);
    if (!m) {
      current.push(line);
      continue;
    }
    flush();
    const level = m[1].length;
    const title = m[2].trim();
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    // a level-1 heading equal to the chapter title is the chapter root, not a sub-section
    if (!(level === 1 && chapterTitle && title === chapterTitle)) stack.push({ level, title });
    path = stack.map((s) => s.title);
    current.push(line);
  }
  flush();
  return sections;
}

// inserted by analyzed-pipeline s4 (replaceRef): converted body, blank line, details anchor
const DETAILS_MARKER = '<details><summary>source image</summary>';
const IMAGE_TEXT_MAX_CHARS = 8000; // safety cap: a malformed run must not swallow the chapter

// ---- chapter loading ----

export async function loadChapters(
  docDir: string,
  onSkip?: (skip: { file: string; reason: string }) => void,
) {
  const chDir = path.join(docDir, 'split', 'chapters');
  if (!existsSync(chDir)) return [];
  const files = (await readFile0(chDir)).filter((f) => f.endsWith('.yaml')).sort();
  // sidecar + body reads are independent but bounded: a doc can carry hundreds of
  // chapters, so reads run through a fixed pool instead of one in-flight fd per chapter
  const chapters = await mapPool(files, 16, async (sidecarFile) => {
    let sidecar;
    try {
      sidecar = yaml.load(await readFile(path.join(chDir, sidecarFile), 'utf8'));
    } catch (e) {
      // skip, but SAY so (2026-10-19 audit B-04): a silently dropped chapter removes
      // its content from the Q&A face with no error, no warn, nothing to diff against
      onSkip?.({ file: sidecarFile, reason: `unreadable sidecar: ${(e as Error).message}` });
      return null;
    }
    if (!sidecar) {
      onSkip?.({ file: sidecarFile, reason: 'empty sidecar' });
      return null;
    }
    const mdFile = String(sidecar.file || sidecarFile.replace(/\.yaml$/, '.md'));
    const mdPath = path.join(chDir, mdFile);
    if (!existsSync(mdPath)) {
      onSkip?.({ file: mdFile, reason: 'chapter md missing (sidecar orphaned)' });
      return null;
    }
    let body = '';
    try {
      body = await readFile(mdPath, 'utf8');
    } catch (e) {
      onSkip?.({ file: mdFile, reason: `chapter md unreadable: ${(e as Error).message}` });
      return null;
    }
    return {
      file: mdFile,
      title: String(sidecar.title || ''),
      summary: String(sidecar.summary || ''),
      keywords: Array.isArray(sidecar.keywords) ? sidecar.keywords.map(String) : [],
      pages: sidecar.source?.pages ?? null,
      body,
      images: Array.isArray(sidecar.images) ? sidecar.images : [],
    };
  });
  return chapters.filter((c) => c !== null);
}

async function readFile0(dir: string): Promise<string[]> {
  const { readdir } = await import('node:fs/promises');
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

// ---- image-text extraction ----

// The converted body sits immediately before the details anchor (contiguous non-blank
// lines — html tables and mermaid fences have no internal blank lines in practice).
// Returns '' when no body can be delimited.
export function extractImageTextBody(chapterBody: string, imageRef: string): string {
  let at = 0;
  for (;;) {
    const mk = chapterBody.indexOf(DETAILS_MARKER, at);
    if (mk < 0) return '';
    const blockEnd = chapterBody.indexOf('</details>', mk);
    const block = blockEnd >= 0 ? chapterBody.slice(mk, blockEnd) : chapterBody.slice(mk);
    if (block.includes(`](${imageRef})`)) {
      const before = chapterBody.slice(0, mk);
      const lines = before.split('\n');
      // drop trailing blank separator lines left by the insertion
      let end = lines.length;
      while (end > 0 && lines[end - 1].trim() === '') end -= 1;
      const kept = [];
      let used = 0;
      for (let i = end - 1; i >= 0; i--) {
        if (lines[i].trim() === '') break;
        used += lines[i].length + 1;
        if (used > IMAGE_TEXT_MAX_CHARS) break;
        kept.push(lines[i]);
      }
      return kept.reverse().join('\n').trim();
    }
    at = mk + DETAILS_MARKER.length;
  }
}

// ---- text sub-chunking ----

// Recursive split: prefer the first separator that yields pieces under the limit;
// oversized pieces fall through to the next separator; a final oversized leaf is
// hard-split with overlap. Returns string[].
export function splitLongText(text: string, maxChars: number, overlapRatio: number): string[] {
  if (text.length <= maxChars) return [text];
  for (let s = 0; s < SEPARATORS.length; s++) {
    const sep = SEPARATORS[s];
    const glue = typeof sep === 'string' ? sep : '';
    const present =
      typeof sep === 'string' ? text.includes(sep) : new RegExp(sep.source).test(text);
    if (!present) continue;
    const pieces = typeof sep === 'string' ? text.split(sep) : text.split(sep);
    if (pieces.length < 2) continue;
    const out = [];
    let buf = '';
    const flush = () => {
      if (buf.trim() !== '') out.push(buf);
      buf = '';
    };
    for (const piece of pieces) {
      const candidate = buf ? buf + glue + piece : piece;
      if (candidate.length > maxChars) {
        flush();
        if (piece.length > maxChars) out.push(...splitLongText(piece, maxChars, overlapRatio));
        else buf = piece;
      } else {
        buf = candidate;
      }
    }
    flush();
    if (out.length > 1 || out[0]?.length <= maxChars) return out;
  }
  // no separator helped: hard split with overlap
  const step = Math.max(1, maxChars - Math.floor(maxChars * overlapRatio));
  const out = [];
  for (let i = 0; i < text.length; i += step) {
    const piece = text.slice(i, i + maxChars);
    out.push(piece);
    if (i + maxChars >= text.length) break;
  }
  return out;
}

// ---- published wiki pages (opt-in `wiki` chunk kind) ----

const WIKI_ORD_BASE = 7000;

/** Locked relative .md paths only; no absolute/escaping paths enter the index. */
function isWikiPagePath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !value.endsWith('.md') ||
    path.isAbsolute(value) ||
    value.includes('\\')
  )
    return false;
  return value.split('/').every((segment) => segment && segment !== '.' && segment !== '..');
}

interface WikiAnchor {
  uri: string;
  page: number;
  chapterFile: string;
  textHash: string;
}

/**
 * Hydrate `chapterFile` ONLY from an evidence anchor that resolves in this
 * library's corpus AND belongs to this doc AND spans a chapter of this doc.
 * A page with no such anchor is skipped, never emitted with a guessed chapter.
 */
export function resolveWikiAnchor(
  markdown: string,
  target: string,
  corpusRoot: string,
  chapters: readonly { file: string; pages?: unknown }[],
): WikiAnchor | null {
  const uris = [...markdown.matchAll(/analyzed:\/\/[^\s`)\]]+/g)].map((m) => m[0]);
  for (const uri of uris) {
    let parsed;
    try {
      parsed = parseEvidenceUri(uri);
    } catch {
      continue; // malformed anchors are workitems in the generator, never chunks here
    }
    if (!('target' in parsed) || parsed.target !== target) continue; // one library must not cross into another doc (nop-code URIs never match)
    const resolved = resolveEvidenceUri(uri, corpusRoot);
    if (resolved.status !== 'resolved') continue;
    const chapter = chapters.find((ch) =>
      (Array.isArray(ch.pages) ? ch.pages.map(Number) : []).includes(resolved.page),
    );
    if (!chapter) continue; // no chapter spans that page: no byte-accurate chapterFile
    return { uri, page: resolved.page, chapterFile: chapter.file, textHash: resolved.textHash };
  }
  return null;
}

function wikiTitle(markdown: string, pagePath: string): string {
  const heading = /^#\s+(.+)$/m.exec(markdown);
  return (heading?.[1] || path.basename(pagePath, '.md')).trim();
}

/**
 * Read `<corpusRoot>/wiki/<target>/wiki-state.yaml` and emit chunks for pages
 * whose trust is exactly `published`. Drafts/reviewed pages and the
 * `under_review/` tree are never read. Returns [] when the artifact is absent.
 */
export async function wikiChunksForDoc({
  target,
  corpusRoot,
  chapters,
  onSkip,
}: {
  target: string;
  corpusRoot: string;
  chapters: readonly { file: string; pages?: unknown }[];
  onSkip?: (skip: { file: string; reason: string }) => void;
}) {
  const wikiDir = path.join(corpusRoot, 'wiki', ...target.split('/'));
  const stateFile = path.join(wikiDir, 'wiki-state.yaml');
  if (!existsSync(stateFile)) return [];
  let state: any;
  try {
    state = yaml.load(await readFile(stateFile, 'utf8'));
  } catch (e) {
    onSkip?.({
      file: path.relative(corpusRoot, stateFile),
      reason: `unreadable wiki-state.yaml: ${(e as Error).message}`,
    });
    return [];
  }
  const records = Array.isArray(state?.pages) ? state.pages : [];
  const lineage = Array.isArray(state?.lineage) ? state.lineage : [];
  const chunks: any[] = [];
  const sourceKernel = String(state?.sourceKernel ?? '');
  const compileKey = String(state?.compileKey ?? '');

  for (const record of records) {
    if (record?.trust !== 'published') continue; // drafts never enter the index
    const pagePath = String(record?.path ?? '');
    if (!isWikiPagePath(pagePath)) {
      onSkip?.({ file: pagePath, reason: 'unsafe wiki page path' });
      continue;
    }
    const file = path.join(wikiDir, ...pagePath.split('/'));
    const pagesRoot = path.join(wikiDir, 'pages') + path.sep;
    if (!path.resolve(file).startsWith(pagesRoot)) {
      onSkip?.({ file: pagePath, reason: 'wiki page escapes pages/' });
      continue;
    }
    let markdown: string;
    try {
      markdown = await readFile(file, 'utf8');
    } catch (e) {
      onSkip?.({
        file: pagePath,
        reason: `unpublished or unreadable wiki page: ${(e as Error).message}`,
      });
      continue;
    }
    const anchor = resolveWikiAnchor(markdown, target, corpusRoot, chapters);
    if (!anchor) {
      onSkip?.({
        file: pagePath,
        reason: 'no resolvable evidence anchor; chapterFile not hydrated',
      });
      continue;
    }
    const publishedBy = lineage.find((entry: any) => entry?.page === pagePath);
    const publishRunId = String(publishedBy?.publishRunId ?? '');
    const title = wikiTitle(markdown, pagePath);
    chunks.push({
      chapterFile: anchor.chapterFile,
      kind: 'wiki',
      ord: WIKI_ORD_BASE + chunks.length,
      title: `Wiki: ${title}`,
      summary: `published wiki page ${pagePath}; source=${anchor.uri}; compileKey=${compileKey}; run=${publishRunId}`,
      keywords: ['wiki', pagePath, publishRunId],
      pages: [anchor.page],
      breadcrumb: ['Wiki', title, `chapter:${anchor.chapterFile}`],
      imageRef: null,
      text: markdown,
      wikiPage: pagePath,
      trust: 'published',
      sourceUri: anchor.uri,
      sourceKernel,
      compileKey,
      publishRunId,
    });
  }
  return chunks;
}

// ---- doc → chunks ----

// docDir: analyzed workdir; target: doc target path; docClass: classify doc-class.
// Returns the chunk list for store.upsertDoc.
export async function chunkDoc(
  docDir: string,
  {
    target,
    docClass,
    maxChunkChars = 6000,
    overlapRatio = 0.1,
    onChapterSkip,
    claims = false,
    wiki = false,
    corpusRoot,
    sourceFormat = 'pdf',
    assetCount = 0,
  }: {
    target: string;
    docClass: string | null;
    maxChunkChars?: number;
    overlapRatio?: number;
    onChapterSkip?: (skip: { file: string; reason: string }) => void;
    /** WI11 opt-in: only a library with `features.claims: true` passes this as true. */
    claims?: boolean;
    /** WI5 opt-in: only a library with `features.wiki: true` passes this as true. */
    wiki?: boolean;
    /** Library corpus root used by the WI9 evidence resolver. */
    corpusRoot?: string;
    /** WI19: `state.yaml` source-format; the default `pdf` keeps PDF chunks unchanged. */
    sourceFormat?: string;
    /** WI19: `assets/manifest.yaml` asset count; 0 when the manifest is absent/malformed. */
    assetCount?: number;
  },
) {
  const chapters = await loadChapters(docDir, onChapterSkip);
  const registry = await loadRegistryPageMap(docDir);
  const chunks = [];
  const corpus = corpusRoot ?? path.resolve(docDir, ...target.split('/').map(() => '..'));
  // WI19: Office metadata is keyword-only (the column is persisted, but chunks_fts covers
  // text/title/summary and search hits do not project it). Only chapter text chunks of a
  // non-PDF source carry it; PDF chunks get no new tokens, so their shape is unchanged.
  const officeKeywords =
    sourceFormat.toLowerCase() === 'pdf'
      ? []
      : [
          `source-format=${sourceFormat}`,
          `assets=${Number.isFinite(assetCount) ? Math.max(0, Math.trunc(assetCount)) : 0}`,
        ];

  for (const ch of chapters) {
    const pages = Array.isArray(ch.pages) ? ch.pages.map(Number) : [];
    // Markdown-aware splitting: headings become section boundaries and their full
    // ancestor path is carried into breadcrumb (the reranker and embeddings consume it).
    // A chapter without headings degrades to a single section, i.e. the previous behaviour.
    const sections = markdownSections(ch.body, ch.title);
    let ord = 0;
    for (const sec of sections) {
      const pieces = splitLongText(sec.text, maxChunkChars, overlapRatio);
      for (const text of pieces) {
        chunks.push({
          chapterFile: ch.file,
          kind: 'text',
          ord: ord++,
          title: ch.title,
          summary: ch.summary,
          keywords: [...ch.keywords, ...officeKeywords],
          pages,
          breadcrumb: [ch.title, ...sec.path],
          imageRef: null,
          text,
        });
      }
    }
    // image-text sub-chunks (one per converted image attached to this chapter)
    for (const img of ch.images) {
      if (img.action !== 'converted' || !img.ref) continue;
      const text = extractImageTextBody(ch.body, img.ref);
      if (!text) continue;
      const seq = seqFromRef(img.ref);
      const page = registry.get(img.ref) ?? pages[0] ?? null;
      chunks.push({
        chapterFile: ch.file,
        kind: 'image-text',
        ord: seq,
        title: ch.title,
        summary: ch.summary,
        keywords: ch.keywords,
        pages: page != null ? [page] : pages,
        breadcrumb: [ch.title, `image ${seq} (${img.converted?.kind || 'converted'})`],
        imageRef: img.ref,
        text,
      });
    }
  }
  if (claims) {
    // Claims may live in the doc workdir or at the library corpus root. In both cases
    // the gate runs against the SAME corpus root the WI9 resolver is confined to.
    const root = corpus;
    const localClaimsFile = path.join(docDir, 'claims.yaml');
    const claimDir = existsSync(localClaimsFile) ? docDir : root;
    const accepted = lintClaims(loadClaims(claimDir), root).accepted;
    let claimOrd = 6000;
    for (const claim of accepted) {
      const evidence = claim.evidence[0];
      let parsed;
      try {
        parsed = parseEvidenceUri(evidence.uri);
      } catch {
        continue; // malformed URIs are workitems in lintClaims, never chunks here
      }
      if (!('target' in parsed) || parsed.target !== target) continue; // one library must not cross into another doc (nop-code URIs never match)
      const chapter = chapters.find((ch) =>
        (Array.isArray(ch.pages) ? ch.pages.map(Number) : []).includes(parsed.page),
      );
      if (!chapter) continue; // no chapter spans that page: no byte-accurate chapterFile
      chunks.push({
        chapterFile: chapter.file,
        kind: 'claim',
        ord: claimOrd++,
        title: `Claim: ${claim.claimKey}`,
        summary: claim.statement,
        keywords: [claim.label, claim.status],
        pages: [parsed.page],
        breadcrumb: [chapter.title, `claim ${claim.claimKey}`],
        imageRef: null,
        text: [claim.statement, ...claim.evidence.map((e) => e.quote)].join('\n'),
        claimKey: claim.claimKey,
        status: claim.status,
        label: claim.label,
        source: claim.source,
        compileKey: claim.compileKey,
      } as any);
    }
  }
  if (wiki) {
    // Published pages only; `under_review/` is never on this path. With no opt-in
    // this block is skipped entirely, so non-wiki chunks stay byte-identical.
    chunks.push(
      ...(await wikiChunksForDoc({
        target,
        corpusRoot: corpus,
        chapters,
        onSkip: onChapterSkip,
      })),
    );
  }
  return { target, docClass, chunks };
}

function seqFromRef(ref: string): number {
  const m = ref.match(/img-(\d+)\.(?:png|jpg|jpeg|webp)$/i);
  return m ? Number(m[1]) : Math.abs(hashString(ref)) % 100000;
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

// registry seq/page map: images/image-registry.yaml provides image page positions
async function loadRegistryPageMap(docDir: string) {
  const map = new Map();
  const regPath = path.join(docDir, 'images', 'image-registry.yaml');
  if (!existsSync(regPath)) return map;
  try {
    const reg = (await readYamlFile(regPath)) as { images?: any[] } | null | undefined;
    for (const im of reg?.images || []) {
      if (!im['asset-ref']) continue;
      map.set(String(im['asset-ref']), im.page != null ? Number(im.page) : null);
    }
  } catch {
    // registry unreadable: page falls back to chapter pages
  }
  return map;
}
