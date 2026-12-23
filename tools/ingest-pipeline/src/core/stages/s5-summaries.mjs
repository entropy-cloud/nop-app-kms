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
import { CONVERSION_WORKDIR_LAYOUT } from '../conversion-workdir.mjs';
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

/** Intelligence profiles S5 honors (`run.intelligence`). */
export const INTELLIGENCE_MODES = Object.freeze(['full', 'mechanical']);

/** Reason recorded on a summary produced by the mechanical profile. */
export const MECHANICAL_REASON = 'intelligence-profile-mechanical';

/** Bounds of one extractive chapter summary: 3 sentences, at most 300 chars each and 1200 in total. */
export const MECHANICAL_LIMITS = Object.freeze({ maxSentences: 3, maxSentenceChars: 300, maxTotalChars: 1200 });

/** Bounds of the mechanical document overview (it reads the joined chapter summaries). */
export const OVERVIEW_LIMITS = Object.freeze({ maxSentences: 5, maxSentenceChars: 300, maxTotalChars: 1500 });

/** The resolved profile; an unknown value is a config error, never a silent fallback. */
export function intelligenceProfile(config) {
  const value = config?.run?.intelligence ?? 'full';
  if (!INTELLIGENCE_MODES.includes(value)) {
    throw new Error(`invalid run.intelligence: ${String(value)} (expected ${INTELLIGENCE_MODES.join(' | ')})`);
  }
  return value;
}

function splitSentences(text) {
  return String(text).split(/(?<=[.!?。！？])\s+/).filter(Boolean);
}

function collectSentences(text, { maxSentences, maxSentenceChars, maxTotalChars }) {
  const picked = [];
  let total = 0;
  for (const raw of splitSentences(text)) {
    const sentence = raw.trim();
    if (!sentence) continue;
    const bounded = sentence.length > maxSentenceChars
      ? `${sentence.slice(0, maxSentenceChars - 1).trimEnd()}…`
      : sentence;
    const next = picked.length ? total + 1 + bounded.length : bounded.length;
    if (next > maxTotalChars) break;
    picked.push(bounded);
    total = next;
    if (picked.length >= maxSentences) break;
  }
  return picked.join(' ');
}

/**
 * Extractive chapter summary for the mechanical profile: the first three
 * non-heading sentences, each at most 300 chars and 1200 chars in total.
 */
export function extractiveSummary(body, limits = MECHANICAL_LIMITS) {
  const text = String(body ?? '')
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replace(/<a id="[^"]*"><\/a>/g, ' ')
    .split(/\r?\n/)
    .filter((line) => !/^\s{0,3}#{1,6}\s/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return collectSentences(text, limits);
}

/** Extractive document overview from the same joined chapter-summary block the full prompt reads. */
export function extractiveOverview(chapterBlock, limits = OVERVIEW_LIMITS) {
  // The block is `N. Title: summary` per chapter; the list number is not a
  // sentence, so it is stripped before sentence collection.
  const text = String(chapterBlock ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\d+\.\s+/, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return collectSentences(text, limits);
}

/**
 * Read converter provenance and asset count from the canonical workdir.
 * Only called for a converted source; a missing or malformed file records
 * nulls plus a note and never makes S5 fail.
 */
async function readSourceMetadata(ctx) {
  const notes = [];
  const readMapping = async (relative) => {
    try {
      const parsed = yaml.load(await readFile(path.join(ctx.outDir, relative), 'utf8'));
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        notes.push(`${relative}: not a yaml mapping`);
        return null;
      }
      return parsed;
    } catch (error) {
      notes.push(`${relative}: ${error?.code === 'ENOENT' ? 'missing' : 'unreadable or invalid yaml'}`);
      return null;
    }
  };
  const meta = await readMapping(CONVERSION_WORKDIR_LAYOUT.meta);
  let converter = null;
  if (meta && typeof meta.converter?.engine === 'string' && typeof meta.converter?.version === 'string') {
    converter = { engine: meta.converter.engine, version: meta.converter.version };
  } else if (meta) {
    notes.push(`${CONVERSION_WORKDIR_LAYOUT.meta}: converter is missing or malformed`);
  }
  const manifest = await readMapping(CONVERSION_WORKDIR_LAYOUT.manifest);
  let assets = null;
  if (manifest && Array.isArray(manifest.assets)) {
    assets = manifest.assets.length;
  } else if (manifest) {
    notes.push(`${CONVERSION_WORKDIR_LAYOUT.manifest}: assets is missing or malformed`);
  }
  return { format: ctx.sourceFormat, converter, assets, notes };
}

/** The sidecar fields of this profile: Office metadata (converted sources) and the reason. */
function sidecarProfileFields(ch, metadata, profile) {
  const fields = {};
  if (metadata) {
    fields.source = {
      ...(ch.sidecar.source ?? {}),
      format: metadata.format,
      converter: metadata.converter,
      assets: metadata.assets,
    };
  }
  if (metadata || profile === 'mechanical') {
    fields.reason = profile === 'mechanical' ? MECHANICAL_REASON : null;
  }
  return fields;
}

/** The document.yaml fields of this profile; a PDF run records no null-note metadata. */
function documentProfileFields(metadata, profile) {
  const fields = {};
  if (metadata) {
    fields['source-format'] = metadata.format;
    fields.converter = metadata.converter;
    fields.assets = { count: metadata.assets };
  }
  if (metadata || profile === 'mechanical') {
    fields['ai-status'] = profile === 'mechanical' ? 'mechanical' : 'summarized';
    fields.reason = profile === 'mechanical' ? MECHANICAL_REASON : null;
  }
  return fields;
}

/** The human-readable source metadata block of summary.md. */
function sourceDocumentLines(metadata) {
  if (!metadata) return [];
  return [
    `- Format: ${metadata.format}`,
    `- Converter: ${metadata.converter ? `${metadata.converter.engine} ${metadata.converter.version}` : 'unknown'}`,
    `- Assets: ${metadata.assets === null ? 'unknown' : metadata.assets}`,
  ];
}

/** The Office variables of the document-summary prompt (the template must carry them). */
function promptSourceVariables(ctx, metadata) {
  if (!metadata) {
    return {
      source_format: ctx.sourceFormat ?? 'pdf',
      converter_engine: 'n/a',
      converter_version: 'n/a',
      asset_count: 'n/a',
    };
  }
  return {
    source_format: metadata.format,
    converter_engine: metadata.converter?.engine ?? 'null',
    converter_version: metadata.converter?.version ?? 'null',
    asset_count: metadata.assets === null ? 'null' : metadata.assets,
  };
}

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
  const profile = intelligenceProfile(ctx.config);
  const mechanicalProfile = profile === 'mechanical';
  // A converted source carries the Office metadata; a PDF run records no null-note metadata.
  const metadata = isNonPdfFormat(ctx.sourceFormat) ? await readSourceMetadata(ctx) : null;
  for (const note of metadata?.notes ?? []) ctx.log(`s5: ${note} — recording null source metadata`);

  let prompt = null;
  const nonEnglish = [];

  for (const ch of chapters) {
    const status = ch.sidecar['ai-status'];
    // One-way upgrade: full mode redoes a mechanical summary, mechanical mode never
    // overwrites a summarized one.
    const settled = ch.sidecar.summary && (status === 'summarized' || (mechanicalProfile && status === 'mechanical'));
    if (settled) {
      // A resumed run still fills in metadata a crashed run left off the sidecar,
      // without touching the summary or its status.
      if (metadata && (ch.sidecar.source?.format === undefined || ch.sidecar.reason === undefined)) {
        await writeSidecar(ch, {
          source: {
            ...(ch.sidecar.source ?? {}),
            format: metadata.format,
            converter: metadata.converter,
            assets: metadata.assets,
          },
          reason: ch.sidecar.reason ?? (status === 'mechanical' ? MECHANICAL_REASON : null),
        });
      }
      ctx.log(`chapter ${ch.sidecar.seq ?? ch.file}: already summarized (${ch.sidecar['ai-status']}) — skip`);
      continue;
    }
    let body = await readChapterBody(ch.mdPath);
    if (mechanicalProfile) {
      const summary = extractiveSummary(body) || String(ch.sidecar.title || ch.file);
      await writeSidecar(ch, {
        title: ch.sidecar.title || ch.file,
        summary,
        keywords: [],
        truncated: false,
        'ai-status': 'mechanical',
        ...sidecarProfileFields(ch, metadata, profile),
      });
      ctx.log(`chapter ${ch.sidecar.seq ?? ch.file}: mechanical summary (run.intelligence: mechanical) [${chapters.indexOf(ch) + 1}/${chapters.length}]`);
      continue;
    }
    if (trivialChars > 0 && body.length <= trivialChars) {
      await writeSidecar(ch, {
        title: ch.sidecar.title || ch.file,
        summary: mechanicalSummary(body, trivialChars),
        keywords: [],
        truncated: false,
        'ai-status': 'mechanical',
        ...sidecarProfileFields(ch, metadata, profile),
      });
      ctx.log(`chapter ${ch.sidecar.seq ?? ch.file}: mechanical (trivial, ${body.length} chars) [${chapters.indexOf(ch) + 1}/${chapters.length}]`);
      continue;
    }
    prompt ??= await loadPrompt(ctx.promptsDir, 's5-chapter-summary');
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
      ...sidecarProfileFields(ch, metadata, profile),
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
  if (chaptersClipped) {
    ctx.log(`s5 doc summary: chapter block clipped to ${chapterBlock.length} chars (${chapterIndex.length} chapters)`);
  }
  let docSummaryMd = '';
  if (mechanicalProfile) {
    // No model call: the overview is extracted from the same chapter-summary block
    // the full prompt would read, so the two profiles stay comparable.
    const overview = extractiveOverview(chapterBlock);
    docSummaryMd = `# Document Summary - ${ctx.target}\n\n## Overview\n${overview || '(no chapter summaries)'}`;
  } else {
    // document summary: chapter summaries + first N pages, one call
    const docPrompt = await loadPrompt(ctx.promptsDir, 's5-doc-summary');
    const nFirst = Number(sumCfg['first-pages'] || 5);
    let firstPages;
    if (isNonPdfFormat(ctx.sourceFormat)) {
      // No PDF exists for a converted source: the opening block is the markdown head,
      // sectioned at headings (a heading-less document is one section).
      const fullMd = await readFile(path.join(ctx.outDir, CONVERSION_WORKDIR_LAYOUT.fullMd), 'utf8');
      const block = markdownFirstSections(fullMd, { firstPages: nFirst });
      firstPages = block ? [block] : [];
    } else {
      const { doc } = await loadPdf(ctx.input);
      firstPages = [];
      for (let p = 1; p <= Math.min(nFirst, doc.numPages); p++) {
        firstPages.push(`--- page ${p} ---\n${await pageText(doc, p, { maxChars: 3000 })}`);
      }
    }
    const docRendered = renderSegments(docPrompt, {
      document_title: ctx.target,
      chapter_summaries: chapterBlock,
      first_pages: firstPages.join('\n\n'),
      ...promptSourceVariables(ctx, metadata),
    });
    // quality gate + retry: reject chatter ("We need answer...") and schema echoes the
    // same way chapter summaries are guarded; the structure is part of the prompt contract.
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
  }

  const sourceLines = sourceDocumentLines(metadata);
  const summaryParts = [docSummaryMd.trim(), ''];
  if (sourceLines.length) summaryParts.push('## Source Document', '', ...sourceLines, '');
  summaryParts.push(
    '## Chapter Summaries',
    '',
    '| # | Chapter | Summary |',
    '| --- | --- | --- |',
    ...chapterIndex.map((c) => `| ${c.seq ?? ''} | ${c.title.replace(/\|/g, '\\|')} | ${String(c.summary || '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`),
    '',
  );
  const summaryMd = summaryParts.join('\n');
  await writeFile(path.join(ctx.outDir, 'summary.md'), summaryMd, 'utf8');

  const document = {
    doc: ctx.target,
    source: ctx.input,
    ...documentProfileFields(metadata, profile),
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
  ctx.log(`s5 done (${profile}): ${chapterIndex.length} chapter summaries + document summary${nonEnglish.length ? ` (NON-ENGLISH: ${nonEnglish.join(', ')})` : ''}`);
  return {};
}
