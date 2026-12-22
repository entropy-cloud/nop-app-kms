// src/core/stages/s3-split.mjs — S3: outline-authoritative chapter split.
//
// Three mechanical steps, mirroring tools/scripts/analyzed-split.mjs: strip MinerU's
// own shallow headings (they conflict with the outline authority), then run the repo
// split-chapters flow with --outline (headingize v2) — invoked as a subprocess so the
// code path is byte-identical to the repo pipeline (regression expectation: empty diff).
// Chapter sidecars (<stem>.yaml: title/name-en/slug/pages/sha256/ai-status) are generated
// here; S4/S5 extend them.
//
// Chapter names (docs/architecture/chapter-naming-design.md): the split wipes chapters/
// before writing, so renaming afterwards would be erased by the next S3/S4 re-split.
// Naming therefore lives *inside* S3: pass 1 splits with mechanical slugs, the AI
// doc-level adjudication writes <doc>/chapter-names.yaml, pass 2 re-splits consuming it
// (ASCII slugs + the English-name column in index.md). Documents whose titles are all
// ASCII keep a single pass and pay nothing.
//
// Two modes share this file. The PDF path is the original strip -> headingize flow.
// A markdown-native source (state.yaml carries a non-PDF `source-format`) already has
// reliable converter headings, so native mode treats them as authoritative: it never
// strips them, never runs headingize and never reads outline.yaml. The mode is a state
// check, never a file-extension or anchor heuristic; a PDF state always wins.

import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { writeYamlFile, readYamlFile } from '../../config.mjs';
import * as chapterNames from '../../../lib/chapter-names.mjs';
import { ensureChapterNames, readNames } from '../naming.mjs';
import { readState } from '../state.mjs';
import { FORMAT_FAMILY } from '../source-adapter.mjs';

const require = createRequire(import.meta.url);
const pexecFile = promisify(execFile);
const yaml = require('js-yaml');

const FRONT_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;
const HEADING_RE = /^#{1,6} /;
const ANCHOR_RE = /<a id="pdf-page-(\d+)">/;

/** Closed vocabulary for native-mode contract failures (S3's own, not the adapter's). */
export const SOURCE_SPLIT_ERROR_CODES = Object.freeze(['empty-source', 'source-format-invalid']);

export class SourceSplitError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'SourceSplitError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

// One recorded policy per family. A numeric `level` is a fixed cut depth;
// `max-level` means the configured pipeline.split.max-level (a target override wins).
export const NATIVE_SPLIT_POLICY = Object.freeze({
  spreadsheet: Object.freeze({ level: 1 }),
  presentation: Object.freeze({ level: 2 }),
  prose: Object.freeze({ 'max-level': true }),
});

/**
 * Native split-chapters flags for one format.
 *
 * Native headings are the authority, so the global pipeline.split.level/levels
 * (tuned for the PDF headingize path) are ignored for prose: only an explicit
 * `pipeline.split.target-overrides.<target>` may set them. max-lines/max-bytes
 * apply to every family.
 */
export function nativeSplitArgs({ format, split = {}, override = {} } = {}) {
  const family = FORMAT_FAMILY[format];
  if (!family) {
    throw new SourceSplitError('source-format-invalid', `no native split family for source format: ${String(format)}`, format);
  }
  const policy = NATIVE_SPLIT_POLICY[family];
  const args = [];
  if (policy.level !== undefined) args.push('--level', String(policy.level));
  if (policy['max-level']) {
    const maxLevel = override['max-level'] ?? split['max-level'];
    if (maxLevel !== undefined) args.push('--max-level', String(maxLevel));
  }
  if (family === 'prose') {
    if (override.level !== undefined) args.push('--level', String(override.level));
    else if (override.levels !== undefined) args.push('--levels', String(override.levels));
  }
  const maxLines = override['max-lines'] ?? split['max-lines'];
  if (maxLines !== undefined) args.push('--max-lines', String(maxLines));
  const maxBytes = override['max-bytes'] ?? split['max-bytes'];
  if (maxBytes !== undefined) args.push('--max-bytes', String(maxBytes));
  return args;
}

/**
 * Pure split-chapters argv builder (without `node` and the tool path), shared by
 * both modes. PDF keeps full-stripped.md + `--headingize` (+ `--outline` when the
 * outline has entries); native reads conversion/full.md with neither and carries
 * the family policy flags instead.
 */
export function splitArgsFor({
  mode = 'pdf',
  format = null,
  outlineEntries = 0,
  names = false,
  split = {},
  override = {},
  input,
  outDir,
  outlinePath,
  namesPath,
} = {}) {
  const args = ['--in', input, '--out', outDir];
  if (mode === 'native') {
    args.push(...nativeSplitArgs({ format, split, override }));
    if (names) args.push('--names', namesPath);
    return args;
  }
  args.push('--headingize');
  if (outlineEntries > 0) args.push('--outline', outlinePath);
  if (names) args.push('--names', namesPath);
  // per-target split overrides (config.batch.yaml pipeline.split.target-overrides):
  // docs whose outline depth grain differs from the global --level (CC-DP B-15 class:
  // d1 sections + d2 program chapters uncut under a single-level semantic → mega-chunks)
  const effective = { ...split, ...override };
  if (effective.level) args.push('--level', String(effective.level));
  if (effective.levels) args.push('--levels', String(effective.levels));
  if (effective['max-level']) args.push('--max-level', String(effective['max-level']));
  if (effective['max-lines']) args.push('--max-lines', String(effective['max-lines']));
  if (effective['max-bytes']) args.push('--max-bytes', String(effective['max-bytes']));
  return args;
}

// Native mode is a state check, never a heuristic. An absent source-format is the PDF
// workdir shape and `pdf` is explicit; both take the existing path. A recognized
// non-PDF format is native; anything else is a refusal, not a silent PDF fallback.
function nativeModeOf(state) {
  const format = state?.['source-format'];
  if (format === undefined || format === null || format === 'pdf') return null;
  if (!FORMAT_FAMILY[format]) {
    throw new SourceSplitError('source-format-invalid', `unknown source-format in state.yaml: ${String(format)}`, 'source-format');
  }
  return format;
}

// B-11: MinerU heading lines used to be dropped wholesale; headingize re-inserts only
// outline-matched titles, so unmatched in-page headings lost their text entirely
// (FAQ questions, NOTE sentences, message titles). Contract now:
// - outline-matched heading -> demote (B-21, was: drop). headingize re-inserts it from
//   the outline, and in-place anchoring needs the surviving text line; drop-only made
//   every anchor a page-top stack (Part-V-Communication-Interface round-1 M1/M2).
//   Match is PAGE-SCOPED: a text equal to an outline title only demotes on the pages the
//   outline entry covers; the same text elsewhere is a repeated in-page heading (nccc
//   "欄位說明" x60, one bookmark) and demotes too. Entries without page info fall
//   back to wildcard text-match; a line before the first anchor has no page -> demote.
// - chrome -> drop: pure page numbers, or the same normalized text recurring in the
//   TOP ZONE (first 25% of the page lines) of >=3 pages AND top-zone-dominant
//   (>=50% of its occurrences) = a running header/page furniture. Position, not raw
//   frequency, is the discriminator: freq>=3 alone dropped 116 repeated section
//   headings on AuthManual ("To participate" x20); top-zone count >=3 alone dropped
//   121 field-table labels on nccc ("欄位屬性" x60, 13% top-zone ratio — section
//   labels that occasionally start a page). Documents without pdf-page anchors fall
//   back to the freq>=3 rule;
// - everything else -> demote to a plain text line in place (text survives, marker gone).
// False "matched" loses data, false "unmatched" only duplicates a line the outline also
// inserts, so normalizeTitle stays strict.
export function normalizeTitle(s) {
  return String(s).toLowerCase().replace(/\s+/g, ' ').replace(/[.,;:!?]+$/, '').trim();
}

const TOP_ZONE = 0.25;

export function stripMineruHeadings(md, { titles, promoteStructural, promotePatterns } = {}) {
  // per-target regex list (B-14/CVSMSI variant): non-outline section titles that the
  // B-11 chrome path would demote but which name real chapter boundaries; any hit
  // re-emits as a level-1 heading, same as the built-in chapter/appendix rule.
  const extraPromote = (promotePatterns || []).map((p) => new RegExp(p, 'i'));
  const lines = md.split('\n');
  // map each line to its pdf page (last anchor at or above it) and page bounds
  const pageOf = new Array(lines.length);
  let page = 0;
  let hasAnchors = false;
  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(ANCHOR_RE);
    if (m) { page = Number(m[1]); hasAnchors = true; starts.push(i); }
    pageOf[i] = page;
  }
  const freq = new Map();
  for (let i = 0; i < lines.length; i++) {
    if (!HEADING_RE.test(lines[i])) continue;
    const key = normalizeTitle(lines[i].replace(HEADING_RE, ''));
    if (!key) continue;
    freq.set(key, (freq.get(key) || 0) + 1);
  }
  // top-zone (first 25% of each page) page-set + occurrence count per heading text
  const topZone = new Map();
  const topOcc = new Map();
  if (hasAnchors) {
    for (let s = 0; s < starts.length; s++) {
      const start = starts[s];
      const end = s + 1 < starts.length ? starts[s + 1] : lines.length;
      const span = Math.max(1, end - start);
      for (let i = start; i < end; i++) {
        if (!HEADING_RE.test(lines[i])) continue;
        const key = normalizeTitle(lines[i].replace(HEADING_RE, ''));
        if (!key) continue;
        if ((i - start) / span <= TOP_ZONE) {
          if (!topZone.has(key)) topZone.set(key, new Set());
          topZone.get(key).add(pageOf[i]);
          topOcc.set(key, (topOcc.get(key) || 0) + 1);
        }
      }
    }
  }
  const isChrome = (key) => {
    if (!key || /^(page )?\d+(\s*(of|\/)\s*\d+)?$/i.test(key)) return true;
    const n = freq.get(key);
    if (!n || n < 3) return false;
    if (!hasAnchors) return true;
    return (topZone.get(key)?.size ?? 0) >= 3 && (topOcc.get(key) || 0) >= n * 0.5;
  };
  // outline match: page-scoped when the entries carry pages; wildcard otherwise
  const outlineHit = (key, page) => {
    if (!titles) return false;
    if (titles instanceof Map) {
      const entries = titles.get(key);
      if (!entries) return false;
      return entries.some((e) => e.page == null
        || (page >= 1 && page >= e.page && page <= (e.pageEnd ?? e.page)));
    }
    return titles.has(key);
  };
  let removed = 0;
  let demoted = 0;
  let promoted = 0;
  const out = lines.map((l, idx) => {
    if (!HEADING_RE.test(l)) return l;
    const text = l.replace(HEADING_RE, '').trim();
    const key = normalizeTitle(text);
    // explicit per-target promote patterns outrank the chrome path: an opted-in
    // regex names a real section boundary by construction, even when the same text
    // recurs in top zones (2022-08 G-1-02: 3-page recurrence defeated dominance)
    if (extraPromote.some((re) => re.test(text))) {
      promoted++;
      return `# ${text}`;
    }
    if (isChrome(key)) {
      removed++;
      return '';
    }
    if (outlineHit(key, pageOf[idx])) {
      // B-21: demote instead of drop. headingize (outline mode) re-anchors outline
      // titles IN PLACE when a page line matches; dropping the line destroyed that
      // position, so every heading re-emerged as a page-top stack and each section
      // body landed one chapter late (Part-V-Communication-Interface round-1 M1/M2:
      // 9 empty-shell chapters). Demoted text lets headingize replace the line with
      // the outline heading at its true offset; on a miss the stale text line is a
      // cosmetic duplicate, not a boundary defect.
      demoted++;
      return text;
    }
    // promote-structural: docs whose PDF bookmark tree is incomplete (MIIG-2023:
    // outline ends at p415 while `# Chapter 6..18`/`# Appendix` headings run to p470)
    // lose every non-outline structural heading to this demote path, and headingize
    // (outline-only) never re-inserts a boundary for them — real chapters folded into
    // inherited-name mega-chunks. Re-emit the recognizable structural ones as level-1
    // headings so --levels can cut on them.
    if (promoteStructural && /^(chapter|appendix)\s+[a-z0-9]+(\b|:|\.|,|-)/i.test(text)) {
      promoted++;
      return `# ${text}`;
    }
    demoted++;
    return text;
  });
  return { text: out.join('\n'), removed, demoted, promoted };
}

// 历史章节 frontmatter 的 sha256 未加引号，形如 5006508165e2 会被 YAML 读成浮点（B-17）；
// 一律以原始文本为准
export function rawSha256Of(frontText) {
  const m = String(frontText).match(/^sha256:[ \t]*["']?([0-9a-f]{12})["']?[ \t]*$/mi);
  return m ? m[1] : null;
}

export function parseChapterFrontmatter(md) {
  const m = md.match(FRONT_RE);
  if (!m) return null;
  try {
    const fm = yaml.load(m[1]);
    const raw = fm && rawSha256Of(m[1]);
    if (raw) fm.sha256 = raw;
    return fm;
  } catch {
    return null;
  }
}

export async function run(ctx) {
  const state = await readState(ctx.outDir);
  const nativeFormat = nativeModeOf(state);
  if (nativeFormat) return runMarkdownNative(ctx, nativeFormat);
  const src = path.join(ctx.outDir, 'conversion', 'full.md');
  const md = await readFile(src, 'utf8');
  let titles;
  try {
    const o = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
    titles = new Map();
    for (const e of (o?.entries ?? [])) {
      const key = normalizeTitle(e?.title);
      if (!key) continue;
      if (!titles.has(key)) titles.set(key, []);
      titles.get(key).push({ page: e?.page, pageEnd: e?.['page-end'] ?? e?.pageEnd });
    }
  } catch (e) {
    // 文件缺失（S2-only 运行）可容忍；文件在但解析失败必须炸——静默回退 no-outline 会让
    // 一个未加引号的冒号把整份文档切成 2 章（21.2-technical-enhancement round-2 实例）
    if (e && e.code !== 'ENOENT' && existsSync(path.join(ctx.outDir, 'outline.yaml'))) {
      throw new Error(`outline.yaml unreadable: ${String(e.message).split('\n')[0]}`);
    }
    titles = undefined; // no outline: every heading is "unmatched" and gets demoted
  }
  const splitCfg = ctx.config.pipeline?.split || {};
  const { text: strippedMd, removed, demoted, promoted } = stripMineruHeadings(md, stripOptionsFor(ctx));
  const splitDir = path.join(ctx.outDir, 'split');
  await mkdir(splitDir, { recursive: true });
  await writeFile(path.join(splitDir, 'full-stripped.md'), strippedMd, 'utf8');
  ctx.log(`stripped ${removed} mineru heading line(s), demoted ${demoted} unmatched to body text (B-11)${promoted ? `, promoted ${promoted} structural to level-1` : ''}`);
  await execSplit(ctx);
  const names = await ensureChapterNames(ctx, splitDir);
  if (names?.entries?.length) await execSplit(ctx, { names: true });
  await writeChapterSidecars(ctx);
  ctx.log('split done');
  return {};
}

// Native markdown source: the converter headings are the authority, so this branch
// returns before any stripping. It writes only split/chapters/ + split/index.md
// (never split/full-stripped.md), and its sidecars always carry null pages - even
// when the markdown still contains <a id="pdf-page-N"> anchors (md identity copies
// the input bytes), because those anchors are not the source's page model.
async function runMarkdownNative(ctx, format) {
  ctx.log(`native markdown source (${format}): headings are authoritative - no strip, no headingize`);
  await reSplitNative(ctx, format);
  ctx.log('split done');
  return {};
}

/**
 * Re-run the native split from conversion/full.md against the state's source
 * format (S4 rewrites the markdown after image dispositions and needs the
 * chapters rebuilt). Same contract as the S3 native branch: no strip, no
 * full-stripped.md, no headingize; naming keeps its two-pass contract and is
 * skipped entirely when pipeline.naming.enabled is false; sidecars record null
 * pages. `format` is an optimization for a caller that already resolved it.
 */
export async function reSplitNative(ctx, format = null) {
  const nativeFormat = format ?? nativeModeOf(await readState(ctx.outDir));
  if (!nativeFormat) {
    throw new SourceSplitError('source-format-invalid', `native re-split needs a non-PDF source-format (${ctx.target})`, 'source-format');
  }
  const md = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');
  // split-chapters would emit one (preamble) chapter for an empty input; refuse the
  // empty source before the subprocess so the failure names the real cause.
  if (!md.trim()) {
    throw new SourceSplitError('empty-source', `conversion/full.md is empty for ${ctx.target}`, 'full.md');
  }
  const splitDir = path.join(ctx.outDir, 'split');
  await mkdir(splitDir, { recursive: true });
  await execSplit(ctx, { mode: 'native', format: nativeFormat });
  // Naming keeps its two-pass contract; when naming is disabled the namer is never
  // reached and no naming line is logged.
  const namingCfg = ctx.config?.pipeline?.naming || {};
  if (namingCfg.enabled !== false) {
    const names = await ensureChapterNames(ctx, splitDir);
    if (names?.entries?.length) await execSplit(ctx, { mode: 'native', format: nativeFormat, names: true });
  }
  await writeChapterSidecars(ctx, { pages: false });
}

// Shared split invocation (S3 initial split + S4 re-split after md rewrites + the
// naming second pass). Subprocess on purpose: the repo split-chapters flow keeps
// byte-identical behavior. No-outline docs (105/473 in the corpus census) omit --outline
// so headingize falls back to its TOC-page regex path instead of line-chunking the whole
// document. opts.names adds --names <chapter-names.yaml> (second pass only).
export async function execSplit(ctx, opts = {}) {
  const repoRoot = ctx.packageRoot;
  const tool = path.join(repoRoot, 'lib', 'split-chapters.mjs');
  const splitDir = path.join(ctx.outDir, 'split');
  const mode = opts.mode === 'native' ? 'native' : 'pdf';
  const splitCfg = ctx.config.pipeline?.split || {};
  const splitOverride = splitCfg['target-overrides']?.[ctx.target] || {};
  let outlineEntries = 0;
  // Native mode never reads outline.yaml: converter headings are the authority.
  if (mode === 'pdf') {
    try {
      const o = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
      outlineEntries = o?.entries?.length ?? 0;
    } catch { /* S2-only runs may lack S0 output */ }
  }
  const args = [
    tool,
    ...splitArgsFor({
      mode,
      format: opts.format ?? null,
      outlineEntries,
      names: !!opts.names,
      split: splitCfg,
      override: splitOverride,
      input: mode === 'native'
        ? path.join(ctx.outDir, 'conversion', 'full.md')
        : path.join(splitDir, 'full-stripped.md'),
      outDir: splitDir,
      outlinePath: path.join(ctx.outDir, 'outline.yaml'),
      namesPath: namesFilePath(ctx),
    }),
  ];
  await pexecFile('node', args, { cwd: repoRoot, maxBuffer: 32 * 1024 * 1024 });
}

// Shared strip options (S3 run + S4 pass-3 must agree): per-target promote-structural
export function stripOptionsFor(ctx) {
  const splitCfg = ctx.config.pipeline?.split || {};
  const override = splitCfg['target-overrides']?.[ctx.target] || {};
  const merged = { ...splitCfg, ...override };
  return {
    promoteStructural: !!merged['promote-structural'],
    promotePatterns: Array.isArray(merged['promote-patterns']) ? merged['promote-patterns'].map(String) : [],
  };
}

function namesFilePath(ctx) {
  return path.join(ctx.outDir, chapterNames.NAMES_FILE);
}

// Regenerate chapter sidecars from the chapter frontmatter, preserving AI fields
// (summary/keywords/images) when a sidecar already exists (S4 re-split case), and
// stamping the AI-adjudicated English name from <doc>/chapter-names.yaml
// (docs/architecture/chapter-naming-design.md §4.2).
// pages: false records source.pages as null for every chapter (native mode: page
// anchors in the markdown are not a page model).
export async function writeChapterSidecars(ctx, { pages: recordPages = true } = {}) {
  const chaptersDir = path.join(ctx.outDir, 'split', 'chapters');
  const files = (await readdir(chaptersDir)).filter((f) => f.endsWith('.md')).sort();
  const names = await readNames(ctx.outDir);
  const bySeq = chapterNames.namesBySeq(names?.entries || []);
  let seq = 0;
  for (const f of files) {
    seq += 1;
    const mdText = await readFile(path.join(chaptersDir, f), 'utf8');
    const fm = parseChapterFrontmatter(mdText) || {};
    const pageNums = String(fm.pages || '').split('-').map((n) => Number(n)).filter((n) => Number.isFinite(n));
    let prev = null;
    try {
      prev = await readYamlFile(path.join(chaptersDir, f.replace(/\.md$/, '.yaml')));
    } catch { /* fresh sidecar */ }
    const title = String(fm.title || f.replace(/\.md$/, ''));
    // 名字取命名表（要求标题逐字命中 = 缓存有效）；slug 取实际文件名（第二遍已带 AI slug）
    const entry = bySeq.get(seq);
    const named = entry && entry.title === title
      ? { 'name-en': entry['name-en'], slug: f.replace(/^\d+-/, '').replace(/\.md$/, '') }
      : null;
    const sidecar = {
      seq,
      file: f,
      title,
      ...(named || (prev?.['name-en'] ? { 'name-en': prev['name-en'], slug: prev.slug } : {})),
      source: {
        pages: recordPages && pageNums.length === 2 ? pageNums : null,
        sha256: String(fm.sha256 || ''),
      },
      ...(prev ? {
        summary: prev.summary ?? null,
        keywords: prev.keywords ?? [],
        images: prev.images ?? [],
        'ai-status': prev['ai-status'] ?? 'split',
      } : {
        summary: null,
        keywords: [],
        images: [],
        'ai-status': 'split',
      }),
    };
    await writeYamlFile(path.join(chaptersDir, f.replace(/\.md$/, '.yaml')), chapterNames.orderSidecar(sidecar));
  }
  return files.length;
}
