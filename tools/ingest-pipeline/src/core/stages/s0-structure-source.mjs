// src/core/stages/s0-structure-source.mjs — S0: PDF outline extraction + structure-source
// routing for outline-less documents + TOC cross-check.
//
// Three structure sources (config `pipeline.structure.source`):
//   outline    — PDF outline only (default behavior when source is not auto)
//   auto       — PDF outline first; when it is empty, a StartLux bounded decision routes
//                to TOC-regex (S3's headingize fallback), AI reconstruction, or line chunks
//   (toc-regex / ai-reconstruct can be pinned to skip the decision)
//
// AI reconstruction (GenerativeProvider, Qwen3.8): front-pages text -> outline entries in
// the same schema as the PDF outline, validated (page range, title length, dedupe, order).
// Every routing decision and reconstruction lands in decisions/S0-structure-source.yaml.

import path from 'node:path';
import { createRequire } from 'node:module';
import { loadPdf, extractOutlineEntries, pageText } from '../pdfio.mjs';
import { loadPrompt, renderSegments } from '../prompts.mjs';
import { writeYamlFile } from '../../config.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const TOC_LINE_RE = /^\s*(.{3,140}?)[ .]{2,}(([A-Za-z]?\d{1,4}(?:-[A-Za-z]?\d{1,4}[A-Za-z]?)?))\s*$/gm;
const FENCE_YAML_RE = /```yaml\s*\n([\s\S]*?)```/;

function parseYamlLoose(text) {
  const t = String(text).trim();
  const fenced = t.match(FENCE_YAML_RE);
  const raw = fenced ? fenced[1] : t.replace(/^```ya?ml\s*\n?/, '').replace(/```\s*$/, '');
  try {
    return yaml.load(raw);
  } catch {
    return null;
  }
}

// page-end: next page-carrying entry's page (rough bound for cross-page titles)
function fillPageEnds(entries, nPages) {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.page == null) continue;
    const nxt = entries.slice(i + 1).find((x) => x.page != null);
    e['page-end'] = Math.min(nxt ? nxt.page : nPages, nPages);
  }
  return entries;
}

function dedupeEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    const key = `${String(e.title).toLowerCase()}\u0000${e.page}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

function statsOf(entries) {
  return {
    entries: entries.length,
    'max-depth': entries.reduce((a, e) => Math.max(a, e.depth || 1), 0),
    'unresolved-pages': entries.filter((e) => e.page == null).length,
  };
}

// Validate AI-reconstructed entries: title length, depth clamp, page clamp, dedupe, order.
function validateReconstructedEntries(raw, nPages) {
  const clean = [];
  for (const e of Array.isArray(raw) ? raw : []) {
    const title = String(e?.title || '').trim();
    if (title.length < 3) continue;
    const depth = Math.min(Math.max(1, Number(e?.depth) || 1), 6);
    let page = Number(e?.page);
    if (!Number.isFinite(page)) continue;
    page = Math.min(Math.max(1, Math.round(page)), nPages);
    clean.push({ title, depth, page });
  }
  clean.sort((a, b) => a.page - b.page || a.depth - b.depth);
  return dedupeEntries(clean);
}

async function frontPagesText(ctx, doc, nPages, count, capPerPage) {
  const parts = [];
  for (let p = 1; p <= Math.min(count, nPages); p++) {
    const txt = await pageText(doc, p, { maxChars: capPerPage });
    parts.push(`--- page ${p} ---\n${txt}`);
  }
  return parts.join('\n\n');
}

async function reconstructOutline(ctx, doc, nPages) {
  const count = Number(ctx.config.pipeline?.structure?.['reconstruct-first-pages'] || 10);
  const capPerPage = Number(ctx.config.pipeline?.structure?.['reconstruct-page-chars'] || 1500);
  const prompt = await loadPrompt(ctx.promptsDir, 's0-outline-reconstruct');
  const rendered = renderSegments(prompt, {
    target: ctx.target,
    front_pages: await frontPagesText(ctx, doc, nPages, count, capPerPage),
  });
  const completion = await ctx.complete('summarizer', rendered);
  const parsed = parseYamlLoose(completion.text);
  // no parseable structure (null, chatter scalar, empty entries) all degrade to zero
  // entries — an honest "no visible structure", not a failure; provider errors still throw.
  if (!parsed || typeof parsed !== 'object') return [];
  return validateReconstructedEntries(parsed.entries, nPages);
}

export async function run(ctx) {
  const { doc } = await loadPdf(ctx.input);
  const nPages = doc.numPages;
  const flat = await extractOutlineEntries(doc);
  let entries = dedupeEntries(flat.map((e) => ({ title: e.title, depth: e.depth, page: e.page })));
  fillPageEnds(entries, nPages);
  let outlineSource = 'pdf-outline';

  // TOC-like lines in the front pages (decision evidence + crosscheck)
  const tocLines = [];
  let tocFirstPage = null;
  for (let p = 1; p <= Math.min(12, nPages); p++) {
    const txt = await pageText(doc, p);
    if (!txt) continue;
    let found = false;
    for (const m of txt.matchAll(TOC_LINE_RE)) {
      tocLines.push(m[1].trim());
      found = true;
    }
    if (found && tocFirstPage === null) tocFirstPage = p;
  }

  const sourceCfg = ctx.config.pipeline?.structure?.source || 'outline';
  if (entries.length === 0 && ['auto', 'ai-reconstruct', 'toc-regex'].includes(sourceCfg)) {
    let route = sourceCfg === 'auto' ? null : sourceCfg;
    if (route === null) {
      const prompt = await loadPrompt(ctx.promptsDir, 's0-structure-choice');
      const rendered = renderSegments(prompt, {
        target: ctx.target,
        total_pages: nPages,
        toc_candidates: tocLines.length,
        toc_first_page: tocFirstPage ?? 'none',
        reconstruct_pages: Number(ctx.config.pipeline?.structure?.['reconstruct-first-pages'] || 10),
      });
      const body = rendered.userData.match(/```systemone\s*\n([\s\S]*?)```/);
      if (!body) throw new Error('s0-structure-choice prompt: no ```systemone fence');
      const decision = await ctx.decide('classifier', yaml.load(body[1]));
      route = decision.answers.q_structure_source.choice;
    }
    // Deterministic guards on the routed path — the decision model's answer stays in the
    // audit trail, but physically impossible or wasteful routes are corrected in code:
    //   toc-regex is only feasible when candidates sit within headingize's front-20% window;
    //   chunking a large document wastes recoverable structure — attempt AI reconstruction.
    const corrections = [];
    const frontWindow = Math.max(1, Math.ceil(nPages * 0.2));
    const tocFeasible = tocFirstPage !== null && tocFirstPage <= frontWindow;
    if (route === 'toc-regex' && !tocFeasible) {
      corrections.push(`toc-regex infeasible (candidates first on page ${tocFirstPage}, window 1..${frontWindow})`);
      route = 'ai-reconstruct';
    }
    if (route === 'chunk' && nPages >= 20) {
      corrections.push(`chunk overridden for large document (${nPages} pages)`);
      route = 'ai-reconstruct';
    }
    if (corrections.length) ctx.log(`S0 route corrected: ${corrections.join('; ')}`);
    if (route === 'ai-reconstruct') {
      outlineSource = 'ai-reconstruct';
      entries = fillPageEnds(await reconstructOutline(ctx, doc, nPages), nPages);
      ctx.log(`S0: AI reconstructed ${entries.length} outline entr(ies)`);
    } else {
      ctx.log(`S0: structure source routed to ${route} (outline empty)`);
    }
    await ctx.decision('S0-structure-source', {
      stage: 'S0-structure-source',
      kind: 'structure-source-route',
      detail: {
        'outline-entries': 0,
        'toc-candidates': tocLines.length,
        'toc-first-page': tocFirstPage,
        route,
        ...(corrections.length ? { 'route-corrections': corrections } : {}),
        'reconstructed-entries': outlineSource === 'ai-reconstruct' ? entries.length : 0,
        'reconstructed-sample': entries.slice(0, 5).map((e) => `${e.title} (p${e.page}, d${e.depth})`),
      },
    });
  }

  const out = {
    target: ctx.target,
    source: ctx.input,
    'outline-source': outlineSource,
    'total-pages': nPages,
    entries,
    stats: statsOf(entries),
  };
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), out);

  const ratio = entries.length ? tocLines.length / entries.length : 0;
  // An empty outline against a TOC-bearing document is itself a mismatch: the
  // reconstructor lost all structure (0 vs >=5 toc candidates) and must be
  // surfaced for arbitration, not reported as "crosscheck ok".
  const emptyAgainstToc = entries.length === 0 && tocLines.length >= 5;
  const mismatch =
    emptyAgainstToc ||
    (entries.length > 0 && (tocLines.length < entries.length * 0.5 || tocLines.length > entries.length * 2.0));
  if (mismatch) {
    await ctx.workitem('S0-crosscheck', {
      id: 'S0-crosscheck',
      stage: 'S0-structure-source',
      kind: 'crosscheck-mismatch',
      detail: {
        'outline-entries': entries.length,
        'toc-text-entries': tocLines.length,
        ratio: Math.round(ratio * 100) / 100,
        'toc-sample': tocLines.slice(0, 10),
      },
    });
    ctx.log(`workitem S0-crosscheck: outline ${entries.length} vs toc-text ${tocLines.length}`);
  } else {
    ctx.log(`crosscheck ok: outline ${entries.length} vs toc-text ${tocLines.length}`);
  }
  ctx.log(`outline.yaml: ${entries.length} entries via ${outlineSource}, max depth ${out.stats['max-depth']}, unresolved ${out.stats['unresolved-pages']}`);
  return {};
}
