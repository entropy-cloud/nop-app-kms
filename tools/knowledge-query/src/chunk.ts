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

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const SEPARATORS = ['\n## ', '\n\n', '\n'];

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
    if (!text.includes(sep)) continue;
    const pieces = text.split(sep).filter((p: string) => p.trim() !== '');
    if (pieces.length < 2) continue;
    const out = [];
    let buf = '';
    const flush = () => {
      if (buf.trim() !== '') out.push(buf);
      buf = '';
    };
    for (const piece of pieces) {
      const candidate = buf ? buf + sep + piece : piece;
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
  }: {
    target: string;
    docClass: string | null;
    maxChunkChars?: number;
    overlapRatio?: number;
    onChapterSkip?: (skip: { file: string; reason: string }) => void;
  },
) {
  const chapters = await loadChapters(docDir, onChapterSkip);
  const registry = await loadRegistryPageMap(docDir);
  const chunks = [];

  for (const ch of chapters) {
    const pages = Array.isArray(ch.pages) ? ch.pages.map(Number) : [];
    // text sub-chunks
    const pieces = splitLongText(ch.body, maxChunkChars, overlapRatio);
    pieces.forEach((text: string, ord: number) => {
      chunks.push({
        chapterFile: ch.file,
        kind: 'text',
        ord,
        title: ch.title,
        summary: ch.summary,
        keywords: ch.keywords,
        pages,
        breadcrumb: [ch.title],
        imageRef: null,
        text,
      });
    });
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
