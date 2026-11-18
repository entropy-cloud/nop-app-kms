// src/core/pdfio.mjs — pdfjs-dist helpers: document loading, outline extraction, page text.
//
// Outline entries mirror tools/scripts/analyzed-structure-source.py (pypdf) semantics:
// flattened (title, depth 1-based, page 1-based|null) with dest resolution through
// named destinations and page indices. Used by S0 (structure source) and S1 (content
// signal sampling).

import { readFile } from 'node:fs/promises';

const PDFJS_MODULE = 'pdfjs-dist/legacy/build/pdf.mjs';

export async function loadPdf(pdfPath) {
  const pdfjs = await import(PDFJS_MODULE);
  const data = new Uint8Array(await readFile(pdfPath));
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: true }).promise;
  return { doc, pdfjs };
}

// Resolve one outline destination (string name | array [ref, ...]) to a 0-based page index.
async function destToPageIndex(doc, dest) {
  try {
    let arr = dest;
    if (typeof dest === 'string') {
      arr = await doc.getDestination(dest);
      if (!arr) return null;
    }
    if (!Array.isArray(arr) || !arr.length) return null;
    const ref = arr[0];
    if (ref && typeof ref === 'object' && 'num' in ref) {
      const idx = await doc.getPageIndex(ref);
      return idx;
    }
    if (typeof ref === 'number') return ref; // explicit page number destination
    return null;
  } catch {
    return null;
  }
}

// Flatten the nested outline into [{title, depth(1-based), page(1-based|null)}],
// preserving document order. Broken outline objects degrade to an empty list
// (analyzed-structure-source.py parity: corrupt outline == no outline).
export async function extractOutlineEntries(doc) {
  let root = null;
  try {
    root = await doc.getOutline();
  } catch {
    return [];
  }
  if (!Array.isArray(root)) return [];
  const out = [];
  async function walk(items, depth) {
    for (const item of items || []) {
      if (!item) continue;
      const title = String(item.title || '').trim();
      // Parent nodes resolve their own destination too (pypdf flatten parity:
      // every outline node carries an entry, parents included).
      const pageIndex = title ? await destToPageIndex(doc, item.dest) : null;
      if (!title) {
        await walk(item.items, depth);
        continue;
      }
      out.push({ title, depth, page: pageIndex == null ? null : pageIndex + 1 });
      if (Array.isArray(item.items) && item.items.length) {
        await walk(item.items, depth + 1);
      }
    }
  }
  await walk(root, 1);
  return out;
}

const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function stripControlChars(text) {
  return String(text).replace(CONTROL_RE, '');
}

// Extract a single page's text (1-based page number), control-char-stripped, with real
// line breaks preserved (pdfjs hasEOL) so TOC-style line regexes keep working.
// Whitespace-collapsing is the caller's job. Returns '' for unreadable pages.
export async function pageText(doc, page, { maxChars = Infinity } = {}) {
  if (page < 1 || page > doc.numPages) return '';
  try {
    const p = await doc.getPage(page);
    const tc = await p.getTextContent();
    let text = '';
    for (const it of tc.items) {
      if (typeof it.str !== 'string') continue;
      text += it.str + (it.hasEOL ? '\n' : ' ');
    }
    text = stripControlChars(text).replace(/[ \t]+/g, ' ').trim();
    if (text.length > maxChars) text = text.slice(0, maxChars);
    return text;
  } catch {
    return '';
  }
}

export async function pdfNumPages(doc) {
  return doc.numPages;
}
