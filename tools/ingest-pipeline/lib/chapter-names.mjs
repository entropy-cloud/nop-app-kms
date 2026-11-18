// tools/lib/chapter-names.mjs — 章节英文命名共享核（docs/architecture/chapter-naming-design.md）
//
// 政策（设计文档 §3）：slug 只允许 [a-z0-9-]、≤48 字符、首字符为字母或数字；英文名与 slug 同源；
// title 永远是源标题逐字保真（溯源键）；AI 只产出英文名，slug 由本地确定性派生 → 幂等且无自相矛盾。
//
// 三个消费方共用这里的纯函数，保证同一份命名表在「切分消费端」「存量回填端」「机械检查端」
// 得到字节一致的结果：
//   tools/split-chapters.mjs --names           切分时消费（文件名 + index 英文名列）
//   tools/scripts/backfill-chapter-names.mjs  存量原地改名（不重跑 split）
//   tools/scripts/check-chapter-names.mjs     机械执法（文件名/配对/sidecar/index 一致性）

import path from 'node:path';
import { parseYaml, dumpYaml } from './yaml.mjs';

export const NAMES_FILE = 'chapter-names.yaml';
export const NAMES_VERSION = 1;
export const SLUG_MAX = 48;
export const NAME_EN_MAX = 64;
export const SLUG_SHAPE_RE = /^[a-z0-9][a-z0-9-]*$/;
export const CHAPTER_RE = /^(\d+)-(.+)\.(md|yaml)$/;

// gate-reason / 自由文本中章节文件名引用（NNN-slug.md）的单源正则。
// 字符类必须含 CJK（规则 24 前的全 CJK 章名存量，nccc/FISC）与 `.`（历史点号 slug）——
// 各消费方曾手写 4 种字符类，同一 gate-reason 在不同工具下解析出不同章集合
// （2026-10-19 审计 P1-2/F-11：extract-structures 缺 CJK 已实况误判 1 文档）。
// 全局标志供 String.match / matchAll 直接使用（两者都不跨调用残留 lastIndex）。
export const CHAPTER_FILE_RE = /\d{3}-[\w\u4e00-\u9fff.-]*\.md/g;

const INDEX_COLUMNS = ['章节', '英文名（AI 审定）', '文件', '页码范围（PDF）', '行数', 'sha256（前 12）'];
const INDEX_COLUMNS_LEGACY = ['章节', '文件', '页码范围（PDF）', '行数', 'sha256（前 12）'];

export function truncateSlug(slug) {
  if (slug.length <= SLUG_MAX) return slug;
  let cut = slug.slice(0, SLUG_MAX);
  const lastDash = cut.lastIndexOf('-');
  if (lastDash >= Math.floor(SLUG_MAX * 0.6)) cut = cut.slice(0, lastDash);
  return cut.replace(/-+$/g, '');
}

// 英文名 → slug：本地派生（AI 只出 name-en）
export function kebabAscii(nameEn) {
  const s = String(nameEn)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return truncateSlug(s);
}

// 无 AI 时的 ASCII 兜底：取标题里的 ASCII 词根（≥2 字母或 ≥3 位数字，如 0800），
// 全无则 chapter-<seq>。兜底绝不产出 CJK——政策是硬约束，降级靠 workitem 暴露而不是留 CJK。
export function asciiFallbackSlug(title, seq) {
  const tokens = String(title)
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => /[a-z]{2,}/.test(t) || /^\d{3,}$/.test(t));
  return truncateSlug(tokens.join('-') || `chapter-${seq}`);
}

export function isValidSlug(slug) {
  return typeof slug === 'string' && slug.length > 0 && slug.length <= SLUG_MAX
    && SLUG_SHAPE_RE.test(slug) && !slug.includes('--');
}

// 英文名合法性：非 ASCII 字母一律拒（政策：英文名）；允许数字/连字符/括号/点（OAuth 2.0、HTTP 401、v2.1）
export function isValidNameEn(name) {
  if (typeof name !== 'string') return false;
  const s = name.trim();
  if (!s || s.length > NAME_EN_MAX) return false;
  if (/[\n\r\t]/.test(s)) return false;
  if (/[^\x00-\x7F]/.test(s)) return false;
  return /[A-Za-z]/.test(s);
}

// 接受模型给的英文名：只容忍「超长」（本地截到词边界），其余非法一律拒。
// 截断优于丢弃——一个 80 字符但语义正确的名，比 chapter-N 这种占位名有用得多。
export function acceptNameEn(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!s || /[^\x00-\x7F]/.test(s) || !/[A-Za-z]/.test(s)) return null;
  if (s.length <= NAME_EN_MAX) return s;
  let cut = s.slice(0, NAME_EN_MAX);
  const sp = cut.lastIndexOf(' ');
  if (sp >= Math.floor(NAME_EN_MAX * 0.6)) cut = cut.slice(0, sp);
  return cut.replace(/[\s,;:.-]+$/, '') || null;
}

// 拒收原因（写进重试提示，让模型知道该改什么）
export function nameEnRejection(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 'missing';
  if (/[^\x00-\x7F]/.test(s)) return 'contains non-ASCII characters';
  if (!/[A-Za-z]/.test(s)) return 'has no ASCII letters';
  if (s.length > NAME_EN_MAX) return `too long (${s.length} > ${NAME_EN_MAX} chars)`;
  return 'invalid';
}

export function hasNonAsciiTitle(title) {
  return /[^\x00-\x7F]/.test(String(title));
}

// ---- 命名表 chapter-names.yaml -------------------------------------------------

export function namesPath(docDir) {
  return path.join(docDir, NAMES_FILE);
}

export function parseNamesYaml(text) {
  const doc = parseYaml(text) || {};
  const entries = Array.isArray(doc.entries) ? doc.entries : [];
  return {
    version: Number(doc.version) || NAMES_VERSION,
    status: doc.status || 'complete',
    'generated-at': doc['generated-at'] || null,
    model: doc.model || null,
    prompt: doc.prompt || null,
    glossary: Array.isArray(doc.glossary) ? doc.glossary : [],
    entries: entries
      .map((e) => ({
        seq: Number(e.seq),
        title: String(e.title ?? ''),
        'name-en': e['name-en'] == null ? null : String(e['name-en']),
        slug: e.slug == null ? null : String(e.slug),
        source: String(e.source || 'ai'),
      }))
      .filter((e) => Number.isInteger(e.seq) && e.seq > 0)
      .sort((a, b) => a.seq - b.seq),
  };
}

export function serializeNames(doc) {
  return dumpYaml({
    version: doc.version || NAMES_VERSION,
    status: doc.status || 'complete',
    'generated-at': doc['generated-at'] || new Date().toISOString(),
    model: doc.model || null,
    prompt: doc.prompt || null,
    glossary: doc.glossary || [],
    entries: doc.entries.map((e) => ({
      seq: e.seq,
      title: e.title,
      'name-en': e['name-en'],
      slug: e.slug,
      source: e.source || 'ai',
    })),
  });
}

export function namesBySeq(entries) {
  const m = new Map();
  for (const e of entries || []) m.set(e.seq, e);
  return m;
}

// 缓存键：seq + 源标题逐字（重拆后 seq 会漂移，标题逐字匹配才能安全复用）
export function entryReusable(entry, seq, title) {
  return !!entry && entry.seq === seq && entry.title === title
    && isValidNameEn(entry['name-en']) && isValidSlug(entry.slug);
}

// slug 唯一化：同英文名在源里真实存在时按出现顺序加 -2/-3（沿用 split-chapters 现状口径）
export function uniqueSlugs(entries) {
  const seen = new Map();
  return entries.map((e) => {
    let slug = truncateSlug(kebabAscii(e['name-en'])) || asciiFallbackSlug(e.title, e.seq);
    const n = (seen.get(slug) || 0) + 1;
    seen.set(slug, n);
    if (n > 1) slug = truncateSlug(`${slug}-${n}`);
    return { ...e, slug };
  });
}

// 本地硬校验：形状 + 同源 + 覆盖。语义翻没翻对不在机械范围（人看 index 英文名列）。
export function validateNames(entries, chapters) {
  const issues = [];
  const bySeq = new Map(entries.map((e) => [e.seq, e]));
  for (const c of chapters) {
    const e = bySeq.get(c.seq);
    if (!e) { issues.push({ seq: c.seq, code: 'N-MISSING', msg: `no naming entry for seq ${c.seq}` }); continue; }
    if (e.title !== c.title) issues.push({ seq: c.seq, code: 'N-TITLE', msg: 'entry title != chapter title (cache stale)' });
    if (!isValidNameEn(e['name-en'])) issues.push({ seq: c.seq, code: 'N-EN', msg: `invalid name-en: ${JSON.stringify(e['name-en'])}` });
    if (!isValidSlug(e.slug)) issues.push({ seq: c.seq, code: 'N-SLUG', msg: `invalid slug: ${JSON.stringify(e.slug)}` });
    else if (isValidNameEn(e['name-en']) && !isDedupeSlug(e)) {
      issues.push({ seq: c.seq, code: 'N-DERIVE', msg: `slug ${e.slug} != kebab(name-en)` });
    }
  }
  for (const e of entries) {
    if (!chapters.some((c) => c.seq === e.seq)) issues.push({ seq: e.seq, code: 'N-EXTRA', msg: `entry seq ${e.seq} has no chapter` });
  }
  return { ok: issues.length === 0, issues };
}

function isDedupeSlug(e) {
  const base = kebabAscii(e['name-en']);
  return e.slug === base || (e.slug.replace(/-\d+$/, '') === base && /-\d+$/.test(e.slug));
}

// ---- 章节清单 -------------------------------------------------------------------

export function parseChapterFrontmatter(mdText) {
  const m = String(mdText).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!m) return {};
  try {
    const fm = parseYaml(m[1]) || {};
    // 未加引号的 sha256 形如 5006508165e2 会被 YAML 读成浮点（B-17），以原始文本为准
    const raw = m[1].match(/^sha256:[ \t]*["']?([0-9a-f]{12})["']?[ \t]*$/mi);
    if (raw) fm.sha256 = raw[1];
    return fm;
  } catch {
    return {};
  }
}

export function chapterTitleOf(mdText, file) {
  const fm = parseChapterFrontmatter(mdText);
  if (fm && fm.title) return String(fm.title);
  const h = String(mdText).match(/^#\s+(.+)$/m);
  if (h) return h[1].trim();
  return path.basename(file).replace(/\.(md|yaml)$/, '').replace(/^\d+-/, '');
}

export function chapterSeqOf(file) {
  const m = path.basename(file).match(CHAPTER_RE);
  return m ? Number(m[1]) : NaN;
}

export function chapterFileName(seq, slug) {
  return `${String(seq).padStart(3, '0')}-${slug}.md`;
}

// ---- index.md 行渲染（生成端与回填端共用 → 字节一致）--------------------------

export function indexHeader(withNames) {
  const cols = withNames ? INDEX_COLUMNS : INDEX_COLUMNS_LEGACY;
  return [`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`];
}

export function formatIndexRow({ title, nameEn, file, pageRange, lines, sha }) {
  const cells = [`[${title}](chapters/${file})`];
  if (nameEn !== undefined) cells.push(nameEn ? String(nameEn) : '-');
  cells.push(file, pageRange, String(lines), sha);
  return `| ${cells.join(' | ')} |`;
}

// ---- 存量改名：计划 + 引用重写（纯函数；IO 在工具层）--------------------------

// sidecar 字段顺序（设计文档 §4.2）：文件 → 名 → slug → 溯源；其余字段保持原相对次序
const SIDECAR_ORDER = ['seq', 'file', 'title', 'name-en', 'slug', 'source', 'summary', 'keywords', 'images', 'ai-status'];

export function orderSidecar(side) {
  const out = {};
  for (const k of SIDECAR_ORDER) if (k in side) out[k] = side[k];
  for (const k of Object.keys(side)) if (!(k in out)) out[k] = side[k];
  return out;
}

// 章节清单 → 改名计划（md 与 sidecar 成对：同 stem 是 chunk.mjs 的硬约定）
export function planRenames(chapters, entries) {
  const bySeq = namesBySeq(entries);
  const plans = [];
  for (const c of chapters) {
    const e = bySeq.get(c.seq);
    if (!e || !isValidSlug(e.slug)) continue;
    const nextMd = chapterFileName(c.seq, e.slug);
    if (nextMd === c.file) continue;
    plans.push({
      seq: c.seq,
      title: c.title,
      fromMd: c.file,
      toMd: nextMd,
      fromSide: c.file.replace(/\.md$/, '.yaml'),
      toSide: nextMd.replace(/\.md$/, '.yaml'),
      'name-en': e['name-en'],
      slug: e.slug,
    });
  }
  return plans;
}

// 精确 token 替换：old 之后不得再跟 [A-Za-z0-9._-]，避免 015-foo 误命中 015-foo-bar
export function replaceToken(text, from, to) {
  if (!from || from === to) return text;
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(text).replace(new RegExp(`${esc}(?![A-Za-z0-9._-])`, 'g'), to);
}

// 已有 index.md 就地重写：按表头列名取值 → 重建为 6 列（表头/分隔行与统计行原样语义保留）
// nameEnBySeq：命名表 seq → 英文名 的回退——零改名的文档（表已审定、文件名已就位）也要
// 能把英文名补成列，而不是整列写 '-'
export function rewriteIndexMd(text, plans, nameEnBySeq = new Map()) {
  const map = new Map(plans.map((p) => [p.fromMd, p]));
  const lines = String(text).split('\n');
  const headIdx = lines.findIndex((l) => /^\|\s*章节\s*\|/.test(l));
  if (headIdx < 0) return text;
  const cols = lines[headIdx].split('|').slice(1, -1).map((c) => c.trim());
  const colIdx = new Map(cols.map((c, i) => [c, i]));
  const hasNameEn = colIdx.has('英文名（AI 审定）');
  const cell = (cells, name) => (colIdx.has(name) ? cells[colIdx.get(name)] : undefined);

  const out = [];
  let wroteHeader = false;
  for (const line of lines) {
    if (!/^\|/.test(line)) { out.push(line); continue; }
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const isSep = cells.every((c) => /^-+$/.test(c));
    if (isSep || cells[0] === '章节') {
      if (!wroteHeader) { out.push(...indexHeader(true)); wroteHeader = true; }
      continue;
    }
    const link = cells[0].match(/^\[(.*)\]\(chapters\/(.+)\)$/);
    if (!link) { out.push(line); continue; }
    const [, title, file] = link;
    const plan = map.get(file);
    const seq = file.match(/^(\d+)-/);
    const tableName = seq ? nameEnBySeq.get(Number(seq[1])) : null;
    const nameEn = plan
      ? (plan['name-en'] || '-')
      : (hasNameEn ? (cell(cells, '英文名（AI 审定）') || '-') : (tableName || '-'));
    out.push(formatIndexRow({
      title,
      nameEn,
      file: plan ? plan.toMd : file,
      pageRange: cell(cells, '页码范围（PDF）') ?? 'n/a',
      lines: cell(cells, '行数') ?? '',
      sha: cell(cells, 'sha256（前 12）') ?? '',
    }));
  }
  return out.join('\n');
}

// 其他引用面：table-fixes.yaml / reversed-text-fixes.yaml / decisions/*.yaml / document.yaml
export function rewriteRefText(text, plans) {
  let t = String(text);
  for (const p of plans) {
    t = replaceToken(t, p.fromMd, p.toMd);
    t = replaceToken(t, p.fromSide, p.toSide);
  }
  return t;
}