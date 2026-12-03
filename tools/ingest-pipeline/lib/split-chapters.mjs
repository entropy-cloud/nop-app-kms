#!/usr/bin/env node
// tools/split-chapters.mjs — 长 markdown 按章节拆分 + 生成 index
//
// 适配 data-analysis-tpl 的 split-chapters.mjs；保留 <a id="pdf-page-N"></a> 锚点。
//
// 用法：
//   node tools/split-chapters.mjs --in <full.md> --out <out-dir> [--max-level 2] [--max-lines 800]
//   [--outline <outline.yaml>] [--registry <path|auto>] [--names <chapter-names.yaml>]
//
// 产出：
//   <out-dir>/chapters/<NNN>-<slug>.md
//   <out-dir>/index.md            （给了 --names 则多一列「英文名（AI 审定）」）

import { readFile, writeFile, mkdir, rm, rename, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { argValue, argFlag, fail, log, resolveRoot, slugify, usage } from './util.mjs';
import { headingize, keyify } from './headingize.mjs';
import { readYaml } from './yaml.mjs';

const TOOL = 'split-chapters';
usage(TOOL, 'split-chapters.mjs --root <repo-root> --in <full.md> --out <doc-dir> [--headingize] [--registry auto] [--names <chapter-names.yaml>] [--outline <outline.yaml>] [--levels 1,2,3] [--generate-registry]');
const ANCHOR_RE = /<a id="pdf-page-(\d+)"><\/a>/g;
const LIMITS_PAGES = 50; // 巨型章页数上限（与 evaluate-split maxPages 口径一致）

// 切分只认 headingize 产出的结构标题，不认"源码行本身长得像标题"的行。
// pdftotext 会把安装手册里的 shell 命令注释（`# create MF own default entries`）
// 原样带进 markdown——它们是正文内容，若被当成标题会切出标题壳章
// （cardlink-v2 Installation-Guide p21 的 4 条 cas* 命令实例）。
// 判定：行以 `#` 开头且其规范化文本能在 TOC 标题集合中命中 → 结构标题。
function chapterize(md, tocTitles = null) {
  const lines = md.split(/\r?\n/);
  const linesWithPage = [];
  let lastPage = null;
  for (const line of lines) {
    for (const m of line.matchAll(ANCHOR_RE)) lastPage = Number(m[1]);
    linesWithPage.push({ line, page: lastPage });
  }
  const headingRe = /^(#{1,6})\s+(.+)$/;
  // 与 headingize 同键口径（NFKC + 保留 CJK）。旧 norm 剥 CJK 会把纯中文 TOC 键
  // 归一为空串，而 `k.startsWith("")` 恒真 → 表头行等一切 `#` 行全被当结构标题
  // （FISC 实例：附件二内 `# Item Result` 表头行切出 30+ 假章）。
  const norm = keyify;
  const tocKeys = tocTitles ? new Set([...tocTitles].map(norm).filter((k) => k.length > 0)) : null;
  const headings = [];
  linesWithPage.forEach(({ line, page }, i) => {
    const h = line.match(headingRe);
    if (!h) return;
    // 清洗标题文本内残留的 `#` 前缀（某在线注册表单实例：frontmatter title
    // 带字面 "## " 前缀，源于标题行文本本身以 # 开头——audit 2026-09-18 P1-6）
    const title = h[2].trim().replace(/^#+\s+/, '');
    if (tocKeys && tocKeys.size > 0) {
      const k = norm(title);
      let isToc = false;
      for (const t of tocKeys) {
        // 与 headingize 同口径：键相同、或一侧为另一侧前缀（容忍截断/标点差异）
        if (k === t || (k.length >= 4 && (t.startsWith(k) || k.startsWith(t)))) { isToc = true; break; }
      }
      if (!isToc) return;
    }
    headings.push({ level: h[1].length, title, lineIndex: i, page });
  });
  return { linesWithPage, headings };
}

// fence 自愈（db2-13 SQL Reference 切分事故，2026-12-03）：正文中的孤立 ``` 行
// （PDF→md 转换把 SQL 语法图围栏渲染成不配对围栏）会让 fence 状态错位并级联反转——
// 错位开启点之后的一切标题被当作代码内容跳过，余下整册折叠成单个 mega-chunk，
// 再被 max-lines 切成 `<last-title> (part 1..N)` 通用名切片（db2-13-for-zos-
// sql-reference ch434–582 的 149 片 `unpack-part-N` 实证，正文零丢失但章名全失）。
// 处置 = 边界选取前的确定性配对预扫描：① 配对跨度超过 FENCE_SPAN_CAP 的假跨度
// （含错位反转产生的巨型跨度）两侧降级为内容行；② EOF 悬空 opener 降级。
// 只影响边界选取状态机，不改任何正文行；真实长代码块（>800 行）被降级的代价是
// 其内部标题行参与切分——宁可多切不可吞册。
const FENCE_SPAN_CAP = 800;
const FENCE_HEADING_SUSPICION = 3; // 跨度内标题形行数 > 此值 → 假围栏（真代码块内标题形行极罕见）
const FENCE_MIN_SPAN = 8;          // 含多个标题形行的最短可疑跨度（相邻围栏空跨度不受影响）
function healedFenceIndices(linesWithPage) {
  const toggleIdx = [];
  linesWithPage.forEach(({ line }, i) => { if (/^(```|~~~)/.test(line.trim())) toggleIdx.push(i); });
  // 标题形行前缀和：跨度内标题数用差分 O(1) 判定（真代码块内标题形行极罕见，
  // 错位反转的假跨度内会吞数百个真标题——db2-13 实证 600 行跨度内 300 个 H1）
  const pref = new Array(linesWithPage.length + 1).fill(0);
  for (let i = 0; i < linesWithPage.length; i++) {
    pref[i + 1] = pref[i] + (/^(#{1,6})\s+\S/.test(linesWithPage[i].line) ? 1 : 0);
  }
  let active = new Set(toggleIdx);
  for (;;) {
    let open = null;
    let bad = null;
    for (const i of toggleIdx) {
      if (!active.has(i)) continue;
      if (open === null) { open = i; continue; }
      const span = i - open;
      const headingsInSpan = pref[i] - pref[open];
      const suspicious = headingsInSpan > FENCE_HEADING_SUSPICION && span > FENCE_MIN_SPAN;
      if (span > FENCE_SPAN_CAP || suspicious) { bad = [open, i]; break; }
      open = null;
    }
    if (bad) { active.delete(bad[0]); active.delete(bad[1]); continue; }
    if (open !== null) active.delete(open);
    return active;
  }
}

function pickBoundaries(linesWithPage, headings, maxLevel, maxLines, forceLevel = 0, forceLevels = null) {
  const levels = [...new Set(headings.map((h) => h.level))].sort((a, b) => a - b);
  if (levels.length === 0) {
    const bounds = [{ lineIndex: 0, title: '(preamble)' }];
    let i = maxLines;
    while (i < linesWithPage.length) {
      let cut = -1;
      for (let j = i; j > i - Math.floor(maxLines / 2) && j > 0; j--) {
        if (linesWithPage[j].line.trim() === '') { cut = j; break; }
      }
      if (cut <= 0) break;
      bounds.push({ lineIndex: cut, title: `(part ${bounds.length})` });
      i = cut + maxLines;
    }
    return { boundaries: bounds, level: 0 };
  }
  // --levels 1,2,3：多层集合切分——outline 深度混合的文档（d1 区段 + d2 程序章 +
  // d3 细节）单层语义会把非选中层的标题当普通文本，产生继承前章名的 mega-chunk
  // （CC-DP Files-and-Records 77 页卷入 3 章实例）。集合内每层都产生边界。
  // --level N：显式按第 N 级标题切（忽略 max-level 的"最浅 ≤上限"语义），
  // 供章下节/报文级拆分；该级无任何标题时回退默认语义。
  let level = forceLevel > 0 && levels.includes(forceLevel) ? forceLevel : (levels.find((l) => l <= maxLevel) ?? levels[0]);
  let boundaries = [];
  for (;;) {
    boundaries = [];
    let inCodeFence = false;
    const fences = healedFenceIndices(linesWithPage);
    linesWithPage.forEach(({ line, page }, i) => {
      if (fences.has(i)) inCodeFence = !inCodeFence;
      if (inCodeFence) return;
      const h = line.match(/^(#{1,6})\s+(.+)$/);
      if (h && (forceLevels ? forceLevels.has(h[1].length) : h[1].length === level)) boundaries.push({ lineIndex: i, title: h[2].trim().replace(/^#+\s+/, ''), page });
    });
    if (boundaries.length > 0) break;
    const idx = levels.indexOf(level);
    if (idx < 0 || idx + 1 >= levels.length) break;
    level = levels[idx + 1];
  }
  if (boundaries.length === 0 || boundaries[0].lineIndex > 0) {
    boundaries.unshift({ lineIndex: 0, title: '(preamble)' });
  }
  return { boundaries, level };
}

async function main(args = {}) {
  const get = (k, fb) => args[k] ?? argValue(`--${k}`, fb);
  const root = resolveRoot(get('root'));
  const inMd = path.resolve(get('in') || fail(TOOL, '--in <markdown> is required'));
  const outDir = path.resolve(get('out') || fail(TOOL, '--out <chapter dir> is required'));
  const maxLevel = Number(get('max-level', '2'));
  const maxLines = Number(get('max-lines', '800'));
  const aiValidate = argFlag('--ai-validate');
  try { await realpath(inMd); } catch { fail(TOOL, `--in does not exist: ${inMd}`); }

  const md = await readFile(inMd, 'utf8');
  const srcName = path.basename(inMd);
  // --registry <path|auto>：以 chapter-registry.yaml 为章节事实权威（WI-8 2a）——
  // 边界 = headings 中 canonical 且 file 非空的条目（line-index + title + page），
  // 跳过 chapterize/pickBoundaries；part 切分仍按 max-lines/max-bytes 重算（确定性）。
  let registryBoundaries = null;
  let regStats = null;
  const registryArg = get('registry');
  if (registryArg) {
    const regPath = registryArg === 'auto' ? path.join(outDir, 'chapter-registry.yaml') : path.resolve(registryArg);
    const { parseYaml } = await import('./yaml.mjs');
    const reg = parseYaml(await readFile(regPath, 'utf8'));
    if (!reg || !Array.isArray(reg.headings)) fail(TOOL, `--registry unreadable: ${regPath}`);
    regStats = reg.stats || {};
    registryBoundaries = reg.headings
      .filter((h) => h.canonical !== false && h.file)
      .sort((a, b) => a.seq - b.seq)
      .map((h) => ({ lineIndex: Number(h['line-index']), title: String(h.title), page: Number(h.page) }));
    if (!registryBoundaries.length || registryBoundaries.some((b) => !Number.isInteger(b.lineIndex) || b.lineIndex < 0)) {
      fail(TOOL, `--registry headings missing line-index/page — regenerate registry with --generate-registry`);
    }
    log(TOOL, `registry: ${registryBoundaries.length} boundaries from ${path.basename(regPath)}`);
  }
  // --names <path>：章节英文命名表 <doc>/chapter-names.yaml（docs/architecture/chapter-naming-design.md）——
  // 英文名与 slug 由 AI 文档级审定后落盘，本工具只按 seq + 源标题逐字消费：标题对不上（重拆后
  // 章序号漂移）或 slug 形状非法都退回机械 slug，绝不静默套用过期命名。
  let nameEntries = null;
  let isValidSlug = null;
  const namesArg = get('names');
  if (namesArg) {
    const cn = await import('./chapter-names.mjs');
    const namesPath = path.resolve(namesArg);
    const parsed = cn.parseNamesYaml(await readFile(namesPath, 'utf8'));
    nameEntries = cn.namesBySeq(parsed.entries);
    isValidSlug = cn.isValidSlug;
    log(TOOL, `names: ${parsed.entries.length} entries from ${path.basename(namesPath)} (status=${parsed.status})`);
  }
  // --headingize：TOC 驱动标题恢复（full.md 磁盘内容不变，仅内存视图）
  // --toc-depth N：目录条目深度过滤（N=1 只保留顶层章标题；默认 0 不过滤）
  // --toc-scan：全部条目走单调标题扫描（汇编卷用——目录页码指向子文档页码，
  //             物理页码算术（含偏移）不成立，见 lib/headingize.mjs forceScan 注释）
  let headingizeStats = null;
  let structuredKeys = null;
  let effectiveMd = md;
  // --registry 时按 registry 记录的拆分旗标重建行号上下文（line-index 是
  // headingize 插入标题后的行号——不带同款旗标重跑会漂移）
  if (registryBoundaries) {
    const regFlags = (regStats && regStats['split-flags']) || { headingize: true, 'toc-depth': 0 };
    if (regFlags.headingize) {
      const h = headingize(md, { tocDepth: Number(regFlags['toc-depth'] || 0), forceScan: !!regFlags['toc-scan'] });
      effectiveMd = h.md;
      headingizeStats = h.stats;
      structuredKeys = h.insertedKeys;
    }
  }
  let linesWithPageReg = null;
  if (registryBoundaries) {
    // registry 模式：仍需页锚上下文，不做 headingize（full.md 已含插入标题）
    const lines = effectiveMd.split(/\r?\n/);
    let lastPage = null;
    linesWithPageReg = lines.map((line) => {
      for (const m of line.matchAll(ANCHOR_RE)) lastPage = Number(m[1]);
      return { line, page: lastPage };
    });
  }
  if (!registryBoundaries && argFlag('--headingize')) {
    const tocDepth = Number(get('toc-depth', '0')) || 0;
    // --outline <path>：PDF outline 快照（analyzed S3）——v2 结构源，绕过目录页正则与正文反查
    let outlineEntries = null;
    const outlineArg = get('outline');
    if (outlineArg) {
      const o = await readYaml(path.resolve(outlineArg));
      outlineEntries = Array.isArray(o) ? o : (o && Array.isArray(o.entries) ? o.entries : null);
      if (!outlineEntries) fail(TOOL, `--outline unreadable (need entries list): ${outlineArg}`);
    }
    const h = headingize(md, { tocDepth, forceScan: argFlag('--toc-scan'), outline: outlineEntries });
    effectiveMd = h.md;
    headingizeStats = h.stats;
    structuredKeys = h.insertedKeys;
    if (outlineEntries) {
      log(TOOL, `headingize(outline): ${h.stats.inserted} inserted + ${h.stats.replaced} replaced of ${h.stats.outlineEntries} entries (unmatched=${h.stats.unmatched}, no-anchor=${h.stats.skippedNoAnchor})`);
    } else if (h.stats.tocEntries > 0) {
      log(TOOL, `headingize: ${h.stats.inserted}/${h.stats.tocEntries} TOC headings inserted (unmatched=${h.stats.unmatched}, depth-filtered=${h.stats.depthFiltered || 0}, toc pages: ${h.stats.tocPages.join(',') || 'n/a'})`);
    } else {
      log(TOOL, 'headingize: no TOC entries detected — output unchanged');
    }
  }
  const { linesWithPage, headings } = registryBoundaries
    ? { linesWithPage: linesWithPageReg, headings: registryBoundaries.map((b) => ({ level: 1, title: b.title, lineIndex: b.lineIndex, page: b.page })) }
    : chapterize(effectiveMd, structuredKeys);
  const forceLevel = Number(get('level', '0')) || 0;
  const levelsArg = String(get('levels', '') || '').split(',').map((x) => Number(x.trim())).filter((n) => n >= 1 && n <= 6);
  const forceLevels = levelsArg.length ? new Set(levelsArg) : null;
  const picked = registryBoundaries
    ? { boundaries: registryBoundaries, level: 1 }
    : pickBoundaries(linesWithPage, headings, maxLevel, maxLines, forceLevel, forceLevels);

  const chunks = [];
  const bounds = picked.boundaries;
  // headingize inserts a page-top heading at anchor+1, so a chapter's own
  // `<a id="pdf-page-N">` line sits just above the boundary heading. Walk back over
  // the intervening blank lines to re-home that anchor on the chapter it opens;
  // without this the anchor stays with the previous chapter and short page-top
  // sections lose their only page anchor (TSO/E REXX Reference: 127/310 anchor-less).
  const ANCHOR_ONLY = /^\s*<a id="pdf-page-\d+"><\/a>\s*$/;
  const anchorStart = (idx) => {
    // Page-top chrome (running header, blank lines) may sit between the anchor and
    // the heading; only page chrome — never prose — is crossed while looking back.
    let s = idx;
    let crossed = 0;
    while (s > 0 && crossed < 5) {
      const prev = linesWithPage[s - 1].line;
      if (ANCHOR_ONLY.test(prev)) return s - 1;
      const t = prev.trim();
      if (t === '') { s--; crossed++; continue; }
      // single short line right under an anchor == running header (e.g. "REXX General Concepts")
      if (t.length <= 80 && !/[.!?]$/.test(t) && s >= 2) { s--; crossed++; continue; }
      break;
    }
    return idx;
  };
  const CHUNK_ANCHOR_RE = /<a id="pdf-page-\d+"><\/a>/;
  for (let b = 0; b < bounds.length; b++) {
    const start = b === 0 ? bounds[b].lineIndex : anchorStart(bounds[b].lineIndex);
    const end = b + 1 < bounds.length ? anchorStart(bounds[b + 1].lineIndex) : linesWithPage.length;
    const lines = linesWithPage.slice(start, end).map((x) => x.line);
    const pages = linesWithPage.slice(start, end).map((x) => x.page).filter((p) => p != null);
    // A section that starts mid-page carries no page anchor of its own. Stamp one
    // from its first line's page so every chapter stays traceable to the PDF
    // (deterministic: same input page -> same anchor; no-op when an anchor is present).
    const firstPage = pages.length ? pages[0] : null;
    if (firstPage != null && !lines.some((l) => CHUNK_ANCHOR_RE.test(l))) {
      lines.unshift(`<a id="pdf-page-${firstPage}"></a>`, '');
    }
    chunks.push({
      title: bounds[b].title,
      lines,
      firstIdx: start,
      lastIdx: end,
      firstPage,
      lastPage: pages.length ? pages[pages.length - 1] : null,
    });
  }

  // max-lines 是行数阈值；max-bytes 是字节阈值（码表章节含多字符表格，需字节双限）；
  // max-pages 是页数阈值（WI-13 2026-09-20：稀疏排版章行数少但跨页 >50 同属巨型章，
  // evaluate-split maxPages 上限的 生产侧对齐）
  const maxBytes = Number(get('max-bytes', '60000')); // 60KB
  const finalChunks = [];
  for (const c of chunks) {
    const bytes = c.lines.reduce((a, l) => a + l.length + 1, 0);
    const pageSpan = c.firstPage != null && c.lastPage != null ? c.lastPage - c.firstPage : 0;
    const pageGiant = pageSpan > LIMITS_PAGES;
    if (c.lines.length <= maxLines && bytes <= maxBytes && !pageGiant) { finalChunks.push(c); continue; }
    const lineLimit = pageGiant && c.lines.length <= maxLines ? Math.max(1, Math.floor(c.lines.length / Math.ceil((pageSpan || 1) / LIMITS_PAGES))) : maxLines;
    const effMaxLines = pageGiant ? Math.min(maxLines, lineLimit) : maxLines;
    // 页跨度上限（页巨章用）：每 part 页数 ≤ LIMITS_PAGES
    const pageCapStart = (startLocal) => {
      const p0 = linesWithPage[c.firstIdx + startLocal]?.page;
      if (p0 == null) return c.lines.length;
      let last = startLocal;
      for (let i = startLocal; i < c.lines.length; i++) {
        const pg = linesWithPage[c.firstIdx + i]?.page;
        if (pg != null && pg - p0 >= LIMITS_PAGES) break;
        last = i;
      }
      return last + 1;
    };
    let start = 0;
    let part = 1;
    while (start < c.lines.length) {
      // 双限切分：找最早触线位置
      let end = start + effMaxLines;
      if (pageGiant) {
        const pageEnd = pageCapStart(start);
        if (pageEnd > start && pageEnd < end) end = pageEnd;
      }
      let byteAcc = 0;
      for (let i = start; i < Math.min(end, c.lines.length); i++) { byteAcc += c.lines[i].length + 1; if (byteAcc > maxBytes) { end = i; break; } }
      end = Math.min(end, c.lines.length);
      // 前进保证：单行自身就超过 max-bytes 时上面的字节扫描会把 end 回退到 start，
      // 若不强制推进则 `start = end` 原地踏步 → 死循环，每轮向 finalChunks 追加空块
      // 直到 OOM（实例：MinerU 把 232KB `<td colspan=9>` 破折号填充渲染成单行）。
      // 单行无法按字节再切，必须整行成块；由此产生的巨型章由 oversized-chapter 标记。
      if (end <= start) end = Math.min(start + 1, c.lines.length);
      if (end < c.lines.length) {
        let cut = -1;
        // B-14 变体：part 切点优先吸附标题行（下一节开头让给下一 part），
        // 减少单 outline 节点长区间内小节过程跨 part 断裂；无标题行再回退空行。
        for (let i = end - 1; i > Math.ceil((start + end) / 2) - 1; i--) {
          // i is part-local; linesWithPage is the absolute-document array (vrol-ts
          // round-2 G-R2-01: un-offset scans matched headings from unrelated regions)
          if (/^#{1,6}\s+\S/.test(linesWithPage[c.firstIdx + i].line)) { cut = i; break; }
        }
        if (cut < 0) {
          for (let i = end - 1; i > Math.ceil((start + end) / 2) - 1; i--) {
            if (linesWithPage[c.firstIdx + i].line.trim() === '') { cut = i; break; }
          }
        }
        if (cut > start) end = cut;
      }
      const partPages = linesWithPage.slice(c.firstIdx + start, c.firstIdx + end).map((x) => x.page).filter((p) => p != null);
      finalChunks.push({
        ...c,
        title: `${c.title} (part ${part})`,
        lines: c.lines.slice(start, end),
        // part 块的行号上下文 = 父块偏移 + 局部行号（registry line-index 依赖绝对行号）
        firstIdx: c.firstIdx + start,
        lastIdx: c.firstIdx + end,
        firstPage: partPages.length ? partPages[0] : c.firstPage,
        lastPage: partPages.length ? partPages[partPages.length - 1] : c.lastPage,
      });
      start = end;
      part++;
    }
  }

  // 重建 chapters/：先全量写入临时目录，成功后一次性 rename 交换。原"先 rm -rf 再
  // 逐章写"在写入中途失败（磁盘满/SIGINT/单章异常）会留下旧章已删+新章半写的混合态，
  // 且 index.md 仍指向已不存在的文件（2026-10-19 审计 P2-14；与成功重跑冲掉手工修复
  // 的已接受风险——AGENTS 规则 24——是两回事，这里治理的是失败路径原子性）。
  const chaptersTmp = path.join(outDir, `.chapters-next-${process.pid}`);
  await rm(chaptersTmp, { recursive: true, force: true });
  await mkdir(chaptersTmp, { recursive: true });
  const finalNames = [];
  const slugSeen = new Map();
  const nameRows = [];
  let namedCount = 0;
  let staleCount = 0;
  let seq = 0;
  for (const c of finalChunks) {
    seq++;
    let slug;
    let nameEn = null;
    const entry = nameEntries ? nameEntries.get(seq) : null;
    if (entry && entry.title === c.title && isValidSlug(entry.slug)) {
      slug = entry.slug;
      nameEn = entry['name-en'] || null;
      namedCount++;
    } else {
      if (entry) staleCount++;
      slug = slugify(c.title, seq);
    }
    // 同名标题去重后缀（重复标题在源里真实存在时文件名仍可区分——audit P1-6）
    const seen = (slugSeen.get(slug) || 0) + 1;
    slugSeen.set(slug, seen);
    // 截断后的尾横杠与去重后缀相接会产生 `xxx--2`（现存 31 个历史 slug）——先裁再拼
    if (seen > 1) slug = `${slug.replace(/-+$/, '')}-${seen}`;
    const name = `${String(seq).padStart(3, '0')}-${slug}.md`;
    finalNames.push(name);
    const sha = createHash('sha256').update(c.lines.join('\n')).digest('hex').slice(0, 12);
    const pageRange = c.firstPage != null ? `pdf-page-${c.firstPage}–${c.lastPage ?? c.firstPage}` : 'n/a';
    const front = [
      '---',
      // JSON.stringify 产出合法 YAML 双引号标量（\" 与 \\ 转义两边兼容）；原手工
      // 替换只处理双引号，标题含反斜杠时产出不闭合的坏 YAML（P3-17）
      `title: ${JSON.stringify(String(c.title))}`,
      `source: ${srcName}`,
      `pages: ${c.firstPage != null ? `${c.firstPage}-${c.lastPage ?? c.firstPage}` : 'n/a'}`,
      // 12 位 hex 形如 5006508165e2 是合法 YAML 浮点，不加引号读回变 500650816500（B-17）
      `sha256: "${sha}"`,
      '---',
      '',
    ].join('\n');
    await writeFile(path.join(chaptersTmp, name), front + c.lines.join('\n').replace(/\n*$/, '\n'), 'utf8');
    nameRows.push({ title: c.title, file: name, pageRange, lines: c.lines.length, sha, nameEn });
  }
  // 6 列（有命名表）或原 5 列（无 --names：normalized 旧树与 fixture 的字节级不变）
  const withNames = !!nameEntries && nameEntries.size > 0;
  const { indexHeader, formatIndexRow } = await import('./chapter-names.mjs');
  const index = [
    `# Chapter Index — ${srcName}`,
    '',
    // 相对路径（可移植）：绝对路径会把本机目录结构泄漏进产物（某在线文档 index 实例）
    `- source: ${path.relative(root, inMd).replace(/\\/g, '/')}`,
    `- chapters: ${finalChunks.length}`,
    // outline 模式（analyzed 路径）stats 字段是 outlineEntries；toc 模式是 tocEntries
    ...(headingizeStats ? [`- headingize: ${headingizeStats.inserted}/${headingizeStats.outlineEntries ?? headingizeStats.tocEntries} TOC headings (unmatched=${headingizeStats.unmatched})`] : []),
    ...(nameEntries ? [`- chapter names: ${namedCount} AI-adjudicated (stale/invalid=${staleCount}, mechanical fallback=${finalChunks.length - namedCount})`] : []),
    `- generated by: ${TOOL} (deterministic; same input reproduces this index byte-for-byte)`,
    '',
    ...indexHeader(withNames),
    ...nameRows.map((r) => formatIndexRow(withNames ? { ...r, nameEn: r.nameEn || '-' } : { ...r, nameEn: undefined })),
    '',
  ].join('\n');
  // 全部章文件已落 tmp 且 index 内容就绪 → 原子交换（rm 旧目录 + rename 窗口极小）
  await rm(path.join(outDir, 'chapters'), { recursive: true, force: true });
  await rename(chaptersTmp, path.join(outDir, 'chapters'));
  await writeFile(path.join(outDir, 'index.md'), index, 'utf8');

  // --generate-registry：写 chapter-registry.yaml（WI-8 2a，schema 见 schemas/chapter-registry.schema.yaml）
  if (argFlag('--generate-registry')) {
    const { dumpYaml } = await import('./yaml.mjs');
    let srcSha = null;
    let srcPdf = null;
    try {
      const fid = (await import('./yaml.mjs')).parseYaml(await readFile(path.join(outDir, 'fidelity.yaml'), 'utf8'));
      srcSha = fid?.['source-sha256'] || null;
      srcPdf = fid?.['source-pdf'] || null;
    } catch { /* fidelity 缺失时退化为 full.md sha */ }
    if (!srcSha) srcSha = createHash('sha256').update(md).digest('hex').slice(0, 12);
    if (!srcPdf) srcPdf = path.relative(outDir, inMd).replace(/\\/g, '/');
    const regSeen = new Map();
    const regHeadings = finalChunks.map((c, i) => {
      const file = finalNames[i];
      const key = c.title.toLowerCase();
      const occ = (regSeen.get(key) || 0) + 1;
      regSeen.set(key, occ);
      const nonEmpty = c.lines.filter((l) => l.trim() !== '' && !/^#{1,6}\s/.test(l.trim()));
      const flags = [];
      if (nonEmpty.length < 8) flags.push('ghost-chapter');
      if (c.lines.length > maxLines * 1.9) flags.push('oversized-chapter');
      if (occ > 1) flags.push('duplicate-toc');
      return {
        seq: i + 1,
        title: c.title,
        'source-level': picked.level || 1,
        'effective-level': 1,
        page: c.firstPage ?? 0,
        'page-end': c.lastPage ?? c.firstPage ?? 0,
        occurrence: occ,
        canonical: true,
        file,
        'line-index': c.firstIdx,
        'nesting-parent': null,
        children: [],
        'toc-match-method': 'source-existing',
        flags,
        notes: '',
        provenance: 'tool',
      };
    });
    const reg = {
      doc: path.relative(path.join(root, 'normalized'), outDir).replace(/\\/g, '/'),
      'source-pdf': srcPdf,
      'source-sha256': srcSha,
      'generated-at': new Date().toISOString(),
      'tool-version': 'split-chapters v2.1',
      headings: regHeadings,
      stats: {
        'total-headings': regHeadings.length,
        'chapter-boundaries': regHeadings.length,
        'max-effective-level': 1,
        'toc-entries': headingizeStats?.tocEntries ?? 0,
        'toc-inserted': headingizeStats?.inserted ?? 0,
        'toc-unmatched': headingizeStats?.unmatched ?? 0,
        'duplicate-toc': regHeadings.filter((h) => h.flags.includes('duplicate-toc')).length,
        'page-offset': 0,
        'ghost-chapters': regHeadings.filter((h) => h.flags.includes('ghost-chapter')).length,
        'flags-count': regHeadings.reduce((acc, h) => { for (const f of h.flags) acc[f] = (acc[f] || 0) + 1; return acc; }, {}),
        // 拆分旗标快照：--registry 消费侧据此重建相同的行号上下文（确定性再拆）
        'split-flags': {
          headingize: !!argFlag('--headingize'),
          outline: get('outline') || null,
          'toc-depth': Number(get('toc-depth', '0')) || 0,
          'toc-scan': !!argFlag('--toc-scan'),
          'max-level': maxLevel,
          'max-lines': maxLines,
          'max-bytes': Number(get('max-bytes', '60000')),
          level: forceLevel,
        },
      },
      verification: { 'verified-at': '', status: 'pending', checks: [], 'missing-pages': [], 'overlapping-pages': [], 'page-coverage': null },
      corrections: [],
    };
    await writeFile(path.join(outDir, 'chapter-registry.yaml'), dumpYaml(reg), 'utf8');
    log(TOOL, `registry written: ${path.relative(root, path.join(outDir, 'chapter-registry.yaml'))} (${regHeadings.length} headings)`);
  }

  log(TOOL, `split ${srcName} into ${finalChunks.length} chapter(s) -> ${path.relative(root, path.join(outDir, 'chapters'))} (index: index.md)`);

  // --ai-validate: Run split validation after splitting
  if (aiValidate) {
    log(TOOL, 'Running AI validation on split chapters...');
    try {
      const { execSync } = await import('node:child_process');
      const validateScript = path.join(root, 'tools', 'scripts', 'validate-split.mjs');
      const target = path.relative(path.join(root, 'normalized'), outDir).replace(/\\/g, '/');
      const output = execSync(`node "${validateScript}" --root "${root}" --target "${target}"`, {
        encoding: 'utf8',
        cwd: root,
      });
      console.log(output);
      log(TOOL, 'AI validation completed');
    } catch (e) {
      log(TOOL, `AI validation FAILED: ${e.message}`);
      process.exitCode = 1; // P3-19: 校验失败不得以 0 退出（`跑了校验` 的日志会误导操作者）
    }
  }
}

const isMain = (() => {
  try { return process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (isMain) main().catch((e) => fail(TOOL, e.message));
export { main };
