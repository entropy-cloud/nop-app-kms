// src/markdown.js — markdown rendering.
//
// The corpus is MinerU output: GFM tables, headings, fenced code, inline spans, and raw
// HTML that must survive — <a id="pdf-page-N"> page anchors, <table>/<td> blocks,
// <sup>/<sub>/<u>. `marked` passes raw HTML through by design, which is exactly what these
// documents need from a renderer.
//
// Nothing here escapes by hand. Chapter text comes from files under analyzed/ read by the
// service, never from a query string, so there is no untrusted markdown in this path; the
// only place user-controlled text reaches the DOM is through React's own escaping (chapter
// file names in the raw view are set as textContent, not innerHTML).

import { marked } from 'marked';

marked.setOptions({
  gfm: true,
  breaks: false,
  headerIds: false, // the corpus carries its own anchors; auto ids would duplicate them
  mangle: false,
});

// Every analyzed chapter opens with a YAML sidecar header (title / source pages / sha256).
// It is metadata, not content: rendering it as prose puts a wall of `key: value` lines
// above the chapter. Split it off and show it as a proper metadata line instead.
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function splitFrontmatter(src) {
  const text = String(src || '');
  const m = text.match(FRONTMATTER);
  if (!m) return { meta: null, body: text };
  return { meta: m[1].trim(), body: text.slice(m[0].length) };
}

/** HTML for the rendered view. One function so the renderer policy lives in one place. */
export function renderMarkdown(src) {
  const { meta, body } = splitFrontmatter(src);
  if (!body.trim()) return '<p class="md-error">(empty chapter)</p>';
  const head = meta
    ? `<div class="md-frontmatter">${meta.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c])}</div>`
    : '';
  try {
    return head + marked.parse(body);
  } catch (e) {
    const msg = String(e?.message || e).replace(
      /[<>&]/g,
      (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c],
    );
    return `<p class="md-error">markdown render failed: ${msg}</p>`;
  }
}

export const VIEW_MODES = ['rendered', 'raw'];
