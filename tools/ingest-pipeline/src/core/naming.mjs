// src/core/naming.mjs — 章节英文名：AI 文档级审定（docs/architecture/chapter-naming-design.md）
//
// 为什么在 S3 内部而不是切分之后：tools/split-chapters.mjs 会 `rm -rf chapters/` 全量重建，
// 事后改名在下一次 S3/S4 重拆时静默消失（F-20261016-003 记录过的竞态家族）。所以流程是
// 第一遍切分（源标题 slug）→ 本模块产出 <doc>/chapter-names.yaml → 第二遍切分消费命名表。
//
// 为什么文档级而不是逐章：术语一致性只有看到全章标题才能保证（逐章孤立翻译必然漂移）。
// 形态 = 1 次术语表（glossary）+ ⌈N/batch-size⌉ 次批量命名，每批携带术语表与已定名。
// AI 只产出 name-en；slug 由共享核本地确定性派生（幂等，且不可能与名不同源）。

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as cn from '../../lib/chapter-names.mjs';
import { loadPrompt, renderSegments } from './prompts.mjs';
import { writeYamlFile } from '../config.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

function parseYamlLoose(text) {
  const t = String(text).trim();
  const fenced = t.match(/```ya?ml\s*\n([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : t.replace(/^```ya?ml\s*\n?/, '').replace(/```\s*$/, '');
  try {
    return yaml.load(raw);
  } catch {
    return null;
  }
}

// 第一遍切分之后的章节清单：seq 取文件名序号（零填充三位 → 字典序即数值序），
// title 取 frontmatter（缺则首个 markdown 标题，再缺则去序号的文件名）。
export async function collectChapters(splitDir) {
  const chDir = path.join(splitDir, 'chapters');
  let files = [];
  try {
    files = (await readdir(chDir)).filter((f) => f.endsWith('.md')).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    const seq = cn.chapterSeqOf(f);
    if (!Number.isInteger(seq)) continue;
    let text = '';
    try {
      text = await readFile(path.join(chDir, f), 'utf8');
    } catch { /* 读不到就用文件名兜底标题 */ }
    out.push({ seq, file: f, title: cn.chapterTitleOf(text, f) });
  }
  return out;
}

export function needsNaming(chapters, mode = 'nonascii') {
  if (mode === 'all') return chapters.length > 0;
  return chapters.some((c) => cn.hasNonAsciiTitle(c.title));
}

export async function readNames(docDir) {
  try {
    return cn.parseNamesYaml(await readFile(cn.namesPath(docDir), 'utf8'));
  } catch {
    return null;
  }
}

// 复用 + 待命名：缓存键 = seq + 源标题逐字（重拆后 seq 漂移时，标题逐字匹配才安全）
export function planNaming(chapters, existing) {
  const bySeq = cn.namesBySeq(existing?.entries || []);
  const reuse = [];
  const pending = [];
  for (const c of chapters) {
    const e = bySeq.get(c.seq);
    if (cn.entryReusable(e, c.seq, c.title)) reuse.push(e);
    else pending.push(c);
  }
  return { reuse, pending };
}

const formatTitles = (chapters) => chapters.map((c) => `${c.seq}. ${c.title}`).join('\n');

const renderGlossary = (glossary) => (glossary.length
  ? glossary.map((g) => `${g.zh} -> ${g.en}`).join('\n')
  : '(empty — derive terms from the chapter titles themselves)');

// 1 次文档级术语表。失败不阻断：返回空表，批次调用靠「已定名」列表维持一致。
export async function buildGlossary(ctx, chapters) {
  const prompt = await loadPrompt(ctx.promptsDir, 's3-chapter-glossary');
  const rendered = renderSegments(prompt, {
    doc_target: ctx.target || '(unknown doc)',
    chapter_count: String(chapters.length),
    chapter_titles: formatTitles(chapters),
  });
  try {
    const res = await ctx.complete('namer', rendered);
    const list = parseYamlLoose(res?.text || '')?.glossary;
    const glossary = (Array.isArray(list) ? list : [])
      .map((g) => ({ zh: String(g?.zh ?? '').trim(), en: String(g?.en ?? '').trim() }))
      .filter((g) => g.zh && g.en && /[A-Za-z]/.test(g.en) && !/[^\x00-\x7F]/.test(g.en));
    ctx.log(`naming: glossary ${glossary.length} term(s)`);
    return glossary;
  } catch (e) {
    ctx.log(`naming: glossary call failed (${e.message}) — continuing without it`);
    return [];
  }
}

// 分批命名。每批携带术语表 + 已定名（跨批一致性）；输出逐条本地硬校验，不合格就只把缺失项再送一次。
export async function nameBatches(ctx, pending, glossary, opts = {}) {
  const batchSize = Math.max(1, Number(opts.batchSize) || 40);
  const maxRetries = Math.max(0, Number(opts.maxRetries ?? 1));
  const prompt = await loadPrompt(ctx.promptsDir, 's3-chapter-names');
  const named = [];
  const fallbackSeqs = [];
  const assigned = [];

  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    let todo = [...batch];
    const rejected = [];
    const got = new Map();
    for (let attempt = 0; attempt <= maxRetries && todo.length; attempt++) {
      const rendered = renderSegments(prompt, {
        doc_target: ctx.target || '(unknown doc)',
        glossary: renderGlossary(glossary),
        assigned: assigned.length ? assigned.slice(-80).join('\n') : '(none yet)',
        chapters: formatTitles(todo),
        // 重试带上被拒原因：模型最常见的失败是把源标题里的中文原样留在 name-en
        rejected: rejected.length ? rejected.join('\n') : '(none)',
      });
      let text = '';
      try {
        text = (await ctx.complete('namer', rendered))?.text || '';
      } catch (e) {
        ctx.log(`naming: batch ${todo[0].seq} call failed (${e.message})`);
        break;
      }
      const list = parseYamlLoose(text)?.names;
      const still = [];
      rejected.length = 0;
      for (const c of todo) {
        const hit = (Array.isArray(list) ? list : []).find((n) => Number(n?.seq) === c.seq);
        const raw = String(hit?.['name-en'] ?? hit?.nameEn ?? '').trim();
        const nameEn = cn.acceptNameEn(raw);
        if (nameEn) got.set(c.seq, nameEn);
        else {
          still.push(c);
          rejected.push(`${c.seq}. ${c.title} -> ${cn.nameEnRejection(raw)}: ${raw ? `"${raw}"` : '(missing)'}`);
        }
      }
      if (!still.length) break;
      todo = still;
      ctx.log(`naming: batch ${still.length} name(s) invalid or missing — retry ${attempt + 1}/${maxRetries}`);
    }
    for (const c of batch) {
      const nameEn = got.get(c.seq);
      if (nameEn) {
        named.push({ seq: c.seq, title: c.title, 'name-en': nameEn, source: 'ai' });
        assigned.push(`${c.seq}. ${nameEn}`);
      } else {
        // 降级不是静默的：ASCII 机械兜底 + workitem（政策不接受 CJK 路径）
        named.push({ seq: c.seq, title: c.title, 'name-en': cn.asciiFallbackSlug(c.title, c.seq), source: 'fallback' });
        fallbackSeqs.push(c.seq);
        assigned.push(`${c.seq}. ${cn.asciiFallbackSlug(c.title, c.seq)} [fallback]`);
      }
    }
    ctx.log(`naming: batch ${batch[0].seq}-${batch[batch.length - 1].seq} named (fallback=${fallbackSeqs.length})`);
  }
  return { entries: named, fallbackSeqs };
}

// 合并复用项与新命名项 → 本地派生 slug 并去重 → 硬校验（slug 与名不同源即报错，不写盘）
function finalizeEntries(reuse, named, chapters) {
  const bySeq = new Map([...reuse, ...named].map((e) => [e.seq, e]));
  const entries = [];
  const seen = new Map();
  for (const c of chapters) {
    const e = bySeq.get(c.seq);
    if (!e) continue;
    let slug = cn.truncateSlug(e.slug || cn.kebabAscii(e['name-en']) || cn.asciiFallbackSlug(c.title, c.seq));
    const n = (seen.get(slug) || 0) + 1;
    seen.set(slug, n);
    if (n > 1) slug = cn.truncateSlug(`${slug}-${n}`);
    entries.push({ seq: c.seq, title: c.title, 'name-en': e['name-en'], slug, source: e.source || 'ai' });
  }
  return entries;
}

// 主入口：产出并落盘 <doc>/chapter-names.yaml + decisions 留痕；返回命名表。
export async function ensureChapterNames(ctx, splitDir) {
  const cfg = ctx.config?.pipeline?.naming || {};
  const chapters = await collectChapters(splitDir);
  if (!chapters.length) return null;

  const existing = await readNames(ctx.outDir);
  const { reuse, pending } = planNaming(chapters, existing);
  if (!pending.length && reuse.length === chapters.length) {
    ctx.log(`naming: reusing ${reuse.length} existing name(s) — nothing to name`);
    return existing;
  }
  const mode = cfg.mode || 'nonascii';
  if (!needsNaming(chapters, mode)) {
    ctx.log('naming: all chapter titles are ASCII — no AI naming needed');
    return null;
  }
  if (cfg.enabled === false) {
    ctx.log('naming: pipeline.naming.enabled=false — keeping mechanical slugs');
    return null;
  }

  const glossary = cfg.glossary === false ? [] : await buildGlossary(ctx, chapters);
  const { entries: named, fallbackSeqs } = await nameBatches(ctx, pending, glossary, cfg);
  const entries = finalizeEntries(reuse, named, chapters);
  const check = cn.validateNames(entries, chapters);
  const model = ctx.config?.models?.namer?.model || ctx.config?.models?.summarizer?.model || null;

  const status = fallbackSeqs.length || !check.ok ? 'partial' : 'complete';
  // dry-run 只算不落盘（命名表、decisions、workitems 都不写）
  if (ctx.dryRun) {
    ctx.log(`naming: [dry-run] ${entries.length} entries (${fallbackSeqs.length} fallback) -> ${status} — nothing written`);
    return { entries, status, dryRun: true };
  }
  await writeYamlFile(cn.namesPath(ctx.outDir), {
    version: cn.NAMES_VERSION,
    status,
    'generated-at': new Date().toISOString(),
    model,
    prompt: 's3-chapter-names.md',
    glossary,
    entries,
  });
  await ctx.decision('S3-chapter-names', {
    stage: 'S3-split',
    kind: 'chapter-naming',
    detail: {
      chapters: chapters.length,
      reused: reuse.length,
      named: named.length - fallbackSeqs.length,
      'fallback-seqs': fallbackSeqs,
      'local-issues': check.issues,
      'glossary-terms': glossary.length,
      model,
      prompt: 's3-chapter-names.md',
    },
  });
  if (fallbackSeqs.length) {
    await ctx.workitem('S3-naming-gap', {
      stage: 'S3-split',
      kind: 'naming-fallback',
      detail: {
        reason: 'AI name missing or invalid — ASCII mechanical slug used instead',
        seqs: fallbackSeqs,
        action: 're-run with a reachable namer endpoint (pipeline.naming.enabled=true)',
      },
    });
  }
  ctx.log(`naming: ${named.length - fallbackSeqs.length} named, ${fallbackSeqs.length} fallback, ${reuse.length} reused → ${status}`);
  return { entries, status };
}