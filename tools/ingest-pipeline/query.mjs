#!/usr/bin/env node
// query.mjs — read-only consumer search over the analyzed/ layout.
//
// Three lookup levels in one tool: doc discovery (classify + document summary),
// chapter location (sidecar title/summary/keywords, optionally chapter body),
// content fetch (--show). The analyzed workdirs are the index: state.yaml gates
// on S5 completion, sidecar yamls carry the per-chapter retrieval fields.
//
// Usage: node query.mjs --root <analyzed> "query terms" [--class A|B|C|D]
//        [--corpus <org[/system]>] [--limit <n>] [--body] [--json]
//        [--show <doc-target> <chapter-file>]

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(PACKAGE_DIR, '..', '..');
const DONE = new Set(['done', 'skipped']);

function parseArgs(argv) {
  const args = { terms: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json' || a === '--body') args[a.slice(2)] = true;
    else if (a === '--show') { args.show = [argv[++i], argv[++i]]; }
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i] ?? true;
    else args.terms.push(a);
  }
  return args;
}

async function* walkDocs(root, corpus) {
  const base = path.join(root, ...(corpus ? corpus.split('/') : []));
  if (!existsSync(base)) return;
  if (existsSync(path.join(base, 'state.yaml'))) {
    yield base;
    return;
  }
  async function* rec(dir) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      if (existsSync(path.join(p, 'state.yaml'))) yield p;
      else yield* rec(p);
    }
  }
  yield* rec(base);
}

async function loadDoc(dir) {
  const state = yaml.load(await readFile(path.join(dir, 'state.yaml'), 'utf8'));
  if (state?.pipeline !== 'analyzed-pipeline-v1') return null;
  const s5 = state.stages?.['S5-fidelity-review']?.status;
  if (!DONE.has(s5)) return null;
  const doc = { dir, target: state.target, class: null, summary: '', chapters: [] };
  try {
    const c = yaml.load(await readFile(path.join(dir, 'classify.yaml'), 'utf8'));
    doc.class = c?.['doc-class'] || null;
  } catch { /* classify optional for lookup */ }
  try {
    doc.summary = await readFile(path.join(dir, 'summary.md'), 'utf8');
  } catch { /* summary optional */ }
  const chDir = path.join(dir, 'split', 'chapters');
  if (!existsSync(chDir)) return doc;
  for (const f of (await readdir(chDir)).filter((f) => f.endsWith('.yaml')).sort()) {
    try {
      const s = yaml.load(await readFile(path.join(chDir, f), 'utf8'));
      doc.chapters.push({
        file: String(s.file || f.replace(/\.yaml$/, '.md')),
        title: String(s.title || ''),
        summary: String(s.summary || ''),
        keywords: Array.isArray(s.keywords) ? s.keywords.map(String) : [],
        pages: s.source?.pages ?? null,
        ai: s['ai-status'] || null,
      });
    } catch { /* skip unreadable sidecar */ }
  }
  return doc;
}

function score(text, terms) {
  const t = text.toLowerCase();
  let s = 0;
  for (const term of terms) {
    const hits = t.split(term).length - 1;
    if (hits) s += hits;
  }
  // an exact phrase match means far more than scattered single terms
  if (terms.length > 1 && t.includes(terms.join(' '))) s += terms.length * 5;
  return s;
}

function snippet(text, terms, width = 200) {
  const low = text.toLowerCase();
  let at = -1;
  for (const term of terms) {
    const i = low.indexOf(term);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return text.slice(0, width).replace(/\s+/g, ' ');
  const start = Math.max(0, at - width / 4);
  return `${start > 0 ? '...' : ''}${text.slice(start, start + width).replace(/\s+/g, ' ')}...`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(String(args.root || path.join(REPO_ROOT, 'analyzed')));
  const terms = args.terms.join(' ').toLowerCase().split(/\s+/).filter(Boolean);
  const limit = Number(args.limit || 8);
  const classFilter = args.class ? String(args.class).toUpperCase() : null;

  if (args.show) {
    const [target, file] = args.show;
    const p = path.join(root, ...target.split('/'), 'split', 'chapters', file);
    process.stdout.write(await readFile(p, 'utf8'));
    return;
  }
  if (!terms.length) {
    console.error('usage: query.mjs [--root analyzed] "terms" [--class C] [--limit 8] [--body] [--json] [--show <target> <chapter.md>]');
    process.exit(1);
  }

  const hits = [];
  for await (const dir of walkDocs(root, args.corpus)) {
    let doc;
    try { doc = await loadDoc(dir); } catch { continue; }
    if (!doc) continue;
    if (classFilter && doc.class !== classFilter) continue;
    const w = { target: 3, keywords: 5, title: 4, summary: 2 };
    for (const ch of doc.chapters) {
      let s = score(ch.title, terms) * w.title + score(ch.summary, terms) * w.summary
        + score(ch.keywords.join(' '), terms) * w.keywords + score(doc.target, terms) * w.target;
      let where = s > 0 ? 'sidecar' : null;
      let bodyText = null;
      if (args.body) {
        try {
          bodyText = await readFile(path.join(dir, 'split', 'chapters', ch.file), 'utf8');
        } catch { /* body optional */ }
        if (bodyText) {
          // length-normalized so a long chapter repeating one common term cannot
          // outrank a short precise hit (sqrt is BM25-ish damping)
          const bs = score(bodyText, terms) / Math.sqrt(bodyText.length / 1000);
          if (bs > s) { s = bs; where = 'body'; }
        }
      }
      if (s <= 0) continue;
      hits.push({ doc, ch, s, where, bodyText });
    }
    const ds = score(doc.summary, terms);
    if (ds > 0 && !doc.chapters.some((c) => hits.some((h) => h.doc === doc && h.s > 0))) {
      hits.push({ doc, ch: null, s: ds, where: 'doc-summary' });
    }
  }
  hits.sort((a, b) => b.s - a.s);
  const top = hits.slice(0, limit);

  if (args.json) {
    process.stdout.write(JSON.stringify(top.map((h) => ({
      target: h.doc.target, class: h.doc.class, where: h.where, score: h.s,
      chapter: h.ch ? { file: h.ch.file, title: h.ch.title, pages: h.ch.pages, keywords: h.ch.keywords } : null,
      snippet: h.where === 'body'
        ? snippet(h.bodyText || h.ch.summary, terms)
        : h.ch ? snippet(h.ch.summary, terms) : snippet(h.doc.summary, terms),
    })), null, 1) + '\n');
    return;
  }
  if (!top.length) {
    console.log(`no hits for: ${args.terms.join(' ')}`);
    return;
  }
  for (let i = 0; i < top.length; i++) {
    const h = top[i];
    const label = h.ch
      ? `${h.ch.file}  "${h.ch.title.slice(0, 60)}"${h.ch.pages ? ` p.${Array.isArray(h.ch.pages) ? h.ch.pages.join('-') : h.ch.pages}` : ''}`
      : '(document summary)';
    console.log(`[${i + 1}] x${h.s} ${h.where}  ${h.doc.target} [${h.doc.class ?? '?'}]`);
    console.log(`    ${label}`);
    const snipSource = h.where === 'body' && h.bodyText ? h.bodyText : (h.ch ? h.ch.summary : h.doc.summary);
    console.log(`    ${snippet(snipSource, terms)}`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((e) => { console.error(e?.stack || e); process.exit(1); });

export { score, walkDocs, loadDoc };
