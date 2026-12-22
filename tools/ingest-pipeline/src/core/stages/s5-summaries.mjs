// src/core/stages/s5-summaries.mjs — S5: per-chapter summaries + document summary.
//
// Each chapter sidecar (ai-status split -> summarized) gets an English summary via the
// summarizer role; the document summary is a single call over the chapter summary array
// plus the first N pages of raw text (design §6). The PrefixCacheGuard proves the
// cross-chapter prefix sharing empirically: N chapter calls, one prompt, zero second
// hashes. Chapters longer than pipeline.summaries.chapter-max-chars are tail-truncated
// and flagged truncated: true in the sidecar (map-reduce split stays an open question).

import { writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { listChapters, readChapterBody, writeSidecar } from '../chapterio.mjs';
import { loadPrompt, renderSegments } from '../prompts.mjs';
import { loadPdf, pageText } from '../pdfio.mjs';
import { isNonPdfFormat } from '../source-adapter.mjs';
import { writeYamlFile } from '../../config.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

// The prompt shows a YAML schema with placeholder values; a lazy model sometimes
// echoes it verbatim. Such output parses fine but is not a summary — reject it.
function looksLikeTemplateEcho(parsed) {
  const s = String(parsed.summary || '');
  const t = String(parsed.title || '');
  return /^</.test(s.trim()) || /^</.test(t.trim()) || /4-8 sentence/.test(s) || /3-8 short/.test(s);
}

const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;

// Glossary/definitions-style outlines bookmark every term, so S3 yields hundreds of
// one-term chapters. Summarizing those with an LLM is cost without insight: the body
// IS the summary. Chapters under the char threshold get a mechanical extract instead.
function mechanicalSummary(body, maxChars) {
  const text = body
    .replace(/^---[\s\S]*?---\n/, '')
    .replace(/<a id="[^"]*"><\/a>/g, '')
    .replace(/[#>*`|]/g, '')
    .split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
  return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
}

function parseYamlLoose(text) {
  const t = String(text).trim();
  const fenced = t.match(/```yaml\s*\n([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : t.replace(/^```ya?ml\s*\n?/, '').replace(/```\s*$/, '');
  try {
    return yaml.load(raw);
  } catch {
    return null;
  }
}

// Fallback field extraction when the model's "YAML" is not valid yaml
// (unquoted colons inside the summary are the common case).
function extractFieldsFallback(text) {
  const t = String(text).replace(/```ya?ml/g, '').replace(/```/g, '');
  const title = t.match(/^title:\s*(.+)$/m)?.[1]?.trim();
  const kwMatch = t.match(/^keywords:\s*(\[.*?\]|.+)$/m)?.[1]?.trim();
  let keywords = [];
  if (kwMatch) {
    try {
      const parsed = yaml.load(`keywords: ${kwMatch}`);
      keywords = Array.isArray(parsed.keywords) ? parsed.keywords.map(String) : [];
    } catch { /* leave empty */ }
  }
  const sumIdx = t.search(/^summary:\s*>?-?\s*$/m);
  let summary = null;
  if (sumIdx >= 0) {
    const rest = t.slice(t.indexOf('\n', sumIdx) + 1);
    const end = rest.search(/^(keywords|title):/m);
    summary = (end >= 0 ? rest.slice(0, end) : rest).split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
  } else {
    const inline = t.match(/^summary:\s*(.+)$/m)?.[1]?.trim();
    if (inline) summary = inline;
  }
  if (!summary) return null;
  return { title, summary, keywords };
}

/**
 * The markdown-native replacement for the PDF first-pages block: the first
 * `firstPages * 3000` characters of conversion/full.md, delimited as
 * `--- section N ---` at every heading. A document without headings is one
 * section; `firstPages <= 0` disables the block.
 */
export function markdownFirstSections(text, { firstPages = 5, charsPerPage = 3000 } = {}) {
  const cap = Math.max(0, firstPages) * charsPerPage;
  if (cap === 0) return '';
  const excerpt = String(text ?? '').slice(0, cap);
  const sections = [];
  let current = [];
  for (const line of excerpt.split('\n')) {
    if (/^#{1,6} /.test(line) && current.length) {
      sections.push(current.join('\n'));
      current = [];
    }
    current.push(line);
  }
  if (current.length) sections.push(current.join('\n'));
  return sections.map((section, i) => `--- section ${i + 1} ---\n${section}`).join('\n\n');
}

export async function run(ctx) {
  const splitDir = path.join(ctx.outDir, 'split');
  const chapters = await listChapters(splitDir);
  if (!chapters.length) throw new Error('no chapters found — run S3 first');
  const sumCfg = ctx.config.pipeline?.summaries || {};
  const maxChars = Number(sumCfg['chapter-max-chars'] || 12000);
  const trivialChars = Number(sumCfg['trivial-max-chars'] ?? 400);

  const prompt = await loadPrompt(ctx.promptsDir, 's5-chapter-summary');
  const nonEnglish = [];

  for (const ch of chapters) {
    if ((ch.sidecar['ai-status'] === 'summarized' || ch.sidecar['ai-status'] === 'mechanical') && ch.sidecar.summary) {
      ctx.log(`chapter ${ch.sidecar.seq ?? ch.file}: already summarized (${ch.sidecar['ai-status']}) — skip`);
      continue;
    }
    let body = await readChapterBody(ch.mdPath);
    if (trivialChars > 0 && body.length <= trivialChars) {
      await writeSidecar(ch, {
        title: ch.sidecar.title || ch.file,
        summary: mechanicalSummary(body, trivialChars),
        keywords: [],
        truncated: false,
        'ai-status': 'mechanical',
      });
      ctx.log(`chapter ${ch.sidecar.seq ?? ch.file}: mechanical (trivial, ${body.length} chars) [${chapters.indexOf(ch) + 1}/${chapters.length}]`);
      continue;
    }
    let truncated = false;
    if (body.length > maxChars) {
      body = body.slice(0, maxChars);
      truncated = true;
    }
    const rendered = renderSegments(prompt, {
      chapter_title: ch.sidecar.title || ch.file,
      chapter_content: body,
    });
    let parsed = null;
    let lastRaw = '';
    for (let attempt = 0; attempt < 2 && !(parsed && parsed.summary); attempt++) {
      const completion = await ctx.complete('summarizer', rendered);
      lastRaw = completion.text;
      const y = parseYamlLoose(completion.text);
      if (y && y.summary) parsed = y;
      else {
        const fb = extractFieldsFallback(completion.text);
        if (fb) parsed = { ...(y || {}), ...fb };
      }
      // template echo: the model copied the prompt's schema example verbatim
      if (parsed && looksLikeTemplateEcho(parsed)) {
        ctx.log(`chapter ${ch.file}: template-echo output rejected, retry ${attempt + 1}/2`);
        parsed = null;
      }
      if (!(parsed && parsed.summary)) {
        ctx.log(`chapter ${ch.file}: summary not extracted, retry ${attempt + 1}/2 — output head: ${String(lastRaw).slice(0, 160).replace(/\n/g, ' ')}`);
      }
    }
    if (!parsed || typeof parsed.summary !== 'string' || !parsed.summary.trim()) {
      throw new Error(`chapter ${ch.file}: summary missing in model output (head: ${String(lastRaw).slice(0, 160).replace(/\n/g, ' ')})`);
    }
    if (CJK_RE.test(String(parsed.summary)) || CJK_RE.test(JSON.stringify(parsed.keywords || []))) {
      nonEnglish.push(ch.file);
    }
    await writeSidecar(ch, {
      title: String(parsed.title || ch.sidecar.title || ch.file),
      summary: String(parsed.summary).trim(),
      keywords: Array.isArray(parsed.keywords) ? parsed.keywords.map(String) : [],
      truncated,
      'ai-status': 'summarized',
    });
    ctx.log(`chapter ${ch.sidecar.seq ?? ch.file}: summarized${truncated ? ' (truncated)' : ''} [${chapters.indexOf(ch) + 1}/${chapters.length}]`);
  }

  // document.yaml: chapter-index rollup from the sidecars
  const refreshed = await listChapters(splitDir);
  const chapterIndex = refreshed.map((ch) => ({
    seq: ch.sidecar.seq ?? null,
    title: ch.sidecar.title ?? ch.file,
    file: `chapters/${ch.file}`,
    pages: ch.sidecar.source?.pages ?? null,
    summary: ch.sidecar.summary ?? null,
    keywords: ch.sidecar.keywords ?? [],
    truncated: ch.sidecar.truncated === true,
  }));

  // document summary: chapter summaries + first N pages, one call
  const docPrompt = await loadPrompt(ctx.promptsDir, 's5-doc-summary');
  const nFirst = Number(sumCfg['first-pages'] || 5);
  let firstPages;
  if (isNonPdfFormat(ctx.sourceFormat)) {
    // No PDF exists for a converted source: the opening block is the markdown head,
    // sectioned at headings (a heading-less document is one section).
    const fullMd = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');
    const block = markdownFirstSections(fullMd, { firstPages: nFirst });
    firstPages = block ? [block] : [];
  } else {
    const { doc } = await loadPdf(ctx.input);
    firstPages = [];
    for (let p = 1; p <= Math.min(nFirst, doc.numPages); p++) {
      firstPages.push(`--- page ${p} ---\n${await pageText(doc, p, { maxChars: 3000 })}`);
    }
  }
  // document summary: chapter summaries + first N pages, one call.
  // The chapter list must be bounded: a 486-chapter code table (formats-tc) fed in
  // full produced a ~75K-token prompt whose generation exceeded the 10-min request
  // timeout (aborted). Keep one trimmed line per chapter and cap the total block;
  // the per-chapter sidecars remain the complete record.
  const perChapterChars = Number(sumCfg['doc-per-chapter-chars'] ?? 220);
  const docMaxChars = Number(sumCfg['doc-max-chars'] ?? 60000);
  const chapterLines = chapterIndex.map((c) => {
    const s = String(c.summary ?? '(no summary)').replace(/\s+/g, ' ');
    return `${c.seq}. ${c.title}: ${s.length > perChapterChars ? `${s.slice(0, perChapterChars)}…` : s}`;
  });
  let chapterBlock = chapterLines.join('\n');
  let chaptersClipped = false;
  if (chapterBlock.length > docMaxChars) {
    // keep head and tail (the opening few and closing chapters carry the framing)
    const head = chapterLines.slice(0, Math.floor(chapterLines.length / 2)).join('\n');
    const tail = chapterLines.slice(-Math.floor(chapterLines.length / 4)).join('\n');
    chapterBlock = `${head.slice(0, Math.floor(docMaxChars * 0.7))}\n[… ${chapterLines.length} chapters total; middle entries omitted from the doc summary input …]\n${tail.slice(-Math.floor(docMaxChars * 0.3))}`;
    chaptersClipped = true;
  }
  const docRendered = renderSegments(docPrompt, {
    document_title: ctx.target,
    chapter_summaries: chapterBlock,
    first_pages: firstPages.join('\n\n'),
  });
  if (chaptersClipped) {
    ctx.log(`s5 doc summary: chapter block clipped to ${chapterBlock.length} chars (${chapterIndex.length} chapters)`);
  }
  // quality gate + retry: reject chatter ("We need answer...") and schema echoes the
  // same way chapter summaries are guarded; the structure is part of the prompt contract.
  let docSummaryMd = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const docCompletion = await ctx.complete('summarizer', docRendered);
    docSummaryMd = String(docCompletion.text).trim();
    const ok = /# Document Summary/.test(docSummaryMd) && /## Overview/.test(docSummaryMd)
      && !/^We need/.test(docSummaryMd) && !/<one paragraph/.test(docSummaryMd) && !/<5-10 bullet/.test(docSummaryMd);
    if (ok) break;
    ctx.log(`doc summary rejected (attempt ${attempt + 1}/3) — head: ${docSummaryMd.slice(0, 120).replace(/\n/g, ' ')}`);
    docSummaryMd = '';
  }
  if (!docSummaryMd) throw new Error('document summary failed quality gate after retry');
  if (CJK_RE.test(docSummaryMd)) nonEnglish.push('summary.md');

  const summaryMd = [
    docSummaryMd,
    '',
    '## Chapter Summaries',
    '',
    '| # | Chapter | Summary |',
    '| --- | --- | --- |',
    ...chapterIndex.map((c) => `| ${c.seq ?? ''} | ${c.title.replace(/\|/g, '\\|')} | ${String(c.summary || '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`),
    '',
  ].join('\n');
  await writeFile(path.join(ctx.outDir, 'summary.md'), summaryMd, 'utf8');

  const document = {
    doc: ctx.target,
    source: ctx.input,
    'summary-md': docSummaryMd,
    'chapter-count': chapterIndex.length,
    'chapter-index': chapterIndex,
    'non-english-outputs': nonEnglish,
  };
  await writeYamlFile(path.join(ctx.outDir, 'document.yaml'), document);
  if (nonEnglish.length) {
    await ctx.workitem('S5-non-english', {
      stage: 'S5-fidelity-review',
      kind: 'non-english-output',
      detail: nonEnglish,
    });
  }
  ctx.log(`s5 done: ${chapterIndex.length} chapter summaries + document summary${nonEnglish.length ? ` (NON-ENGLISH: ${nonEnglish.join(', ')})` : ''}`);
  return {};
}
