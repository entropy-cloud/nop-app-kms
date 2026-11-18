// tools/lib/headingize.mjs — pdftotext 输出的 TOC 驱动标题恢复
//
// pdftotext -layout 产出纯文本（无 markdown 标题），split-chapters 只能按行数分块。
// 本模块从前部目录页（dot-leader + 尾部页码的行，≥3 行成页且页码递增区间连续）
// 提取 (title, page) 条目，在正文对应页把匹配行升级为 markdown 标题。
// 匹配键为小写字母数字前缀（容忍单复数/标点/空白差异）；未命中时依次尝试
// +1/-1 相邻页，最后兜底插入目标页顶部。full.md 磁盘内容不变，仅影响
// split-chapters 的内存视图；统计行用于漂移监测。

const ANCHOR_RE = /<a id="pdf-page-(\d+)"><\/a>/;
// 目录条目：标题 + dot-leader（. . . .）或 ≥2 空格 + 尾部页码。
// 页码三种形态：物理页 `123`，逻辑页 `3-1`（章-页，Amex AEGNS 等规范常用；物理页号未知），
// 中文汇编卷逻辑页 `附件一-1`（FISC 概要设计规格书：附件以自身页码编排）。
// 行尾容忍 `\r`：pdftotext 在部分手册(generic manuals)中把 CRLF 的 `\r` 留在行内，
// 若 `$` 前不吸收它，全部目录条目都会失配 → headingize 退化为 100% 页顶兜底，
// 切分随之碎成行数分块（CM-UM 实例：42/42 目录条目失配，152 章碎片）。
const TOC_ENTRY_RE = /^(.{3,140}?)[ .]{2,}(([A-Za-z]?\d{1,4}(?:-[A-Za-z]?\d{1,4}[A-Za-z]?)?)|附件[一二三四五六七八九十]+-\d+)\s*\r?$/;
const H1_RE = /^(chapter|appendix|part)\s+\d+/i;
// 正文独立的 "Chapter N" / "Appendix A" 行（pdftotext 常把标题拆成两行）——升级为 h1
const BODY_H1_RE = /^(chapter\s+\d+|appendix\s+[a-z]|part\s+\d+)\s*\r?$/i;
// 源码行本身就长得像 markdown 标题（`# ...`）：安装手册里的 shell 命令注释即为实例。
// 这类行是**正文内容**，不得被当作结构标题，也不得被兜底标题压在下面。
const SOURCE_HEADING_LIKE_RE = /^#{1,6}\s+\S/;

function cleanTitle(raw) {
  // 目录尾部点线页码（"Title....16"）是页码引用不是标题成分：TOC_ENTRY_RE 已剥行尾
  // 页码，但折叠行/兜底路径仍可能带着它进来（jcb apple-pay Batch-Interface-Guide
  // 空壳章实例）。先剥 "....NN" 再走既有尾部清理。
  return String(raw).replace(/\.{3,}[ \t]*\d{1,4}[ \t]*$/, '').replace(/[\s.·…]+$/, '').replace(/\s+/g, ' ').trim();
}

// 折叠目录行内嵌条目分隔："....16 后跟空白与更多内容"（段间点线页码引用）。
const INNER_TOC_REF_RE = /[.]{2,}[ \t]*([A-Za-z]?\d{1,4}(?:-[A-Za-z]?\d{1,4}[A-Za-z]?)?)(?=[ \t]+\S)/g;
// 折叠目录行行尾页码：TOC_ENTRY_RE 标题上限 140 截断导致超长折叠行整行失配时，
// 用行尾点线页码定位尾部条目，头部交给 splitMergedTocLine。
const LINE_TOC_TAIL_RE = /[.]{2,}[ \t]*([A-Za-z]?\d{1,4}(?:-[A-Za-z]?\d{1,4}[A-Za-z]?)?)[ \t]*\r?$/;

// pdftotext 把折行/多列目录条目并成一条物理行（jcb apple-pay Batch-Interface-Guide
// 目录 p16："4.2 FILE DIRECTORY....16 4.2.1 File Directory....16 4.2.2 File Name....16"），
// TOC_ENTRY_RE 整行只匹配出一条目，title 内嵌点线页码 → 正文反查必然失配 → 页顶兜底
// 用原始 TOC 行当标题，切出空壳章。此处在匹配成功后按内嵌点线页码二次切分，恢复成
// 逐条目 (title, page)。保守条件：切出的每段标题 cleanTitle 后 >=3 字符且 >=2 段，
// 否则返回 null 按单条目处理，不因误切破坏既有文档。
function splitMergedTocLine(head, tailPage) {
  const segs = [];
  let rest = head;
  for (;;) {
    INNER_TOC_REF_RE.lastIndex = 0;
    const m = INNER_TOC_REF_RE.exec(rest);
    if (!m) break;
    const title = cleanTitle(rest.slice(0, m.index));
    if (title.length < 3) return null;
    segs.push({ title, page: m[1] });
    rest = rest.slice(m.index + m[0].length);
  }
  const lastTitle = cleanTitle(rest);
  if (lastTitle.length < 3) return null;
  segs.push({ title: lastTitle, page: tailPage });
  return segs.length >= 2 ? segs : null;
}

function titleLevel(title) {
  if (H1_RE.test(title)) return 1;
  return 2;
}

function keyify(s) {
  // NFKC 先归一（全角 ＩＣ ↔ IC、全角数字 ↔ 半角），再保留字母数字与 CJK 汉字。
  // CJK 必须保留：FISC 等中文规范的标题匹配键由「节号+汉字标题」构成，
  // 剥掉汉字会让纯中文标题退化为裸数字键（前缀误命中正文引用行），
  // 甚至归一为空串（split-chapters 的 t.startsWith("") 恒真 → 假标题全放行）。
  return s.normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

export { keyify };

// 匹配键：小写字母数字前缀（长度≥4），双向前缀容忍截断/单复数差异。
// 行键超前缀扩展容忍上限：行 = 标题 + 少量尾缀（标点/版本号/单复数）才可原位替换；
// 超限（行是「标题 + 大段正文」的融合行）拒绝——an6022 实例：正文行
// "Subfield 004 (Acceptor Customer Service Phone Number) DE 122, ... contains the phone
// number ..." 以深度-6 标题开头，整行被替换成标题后描述文本丢失（round-2 文本零丢失）。
// 允许短扩展（≤max(24, 30%)）覆盖 "Chapter 3 System Architecture" 这类合法变体。
function keyMatch(lineText, titleKey, maxExtend) {
  const k = keyify(lineText);
  if (k.length < Math.min(4, titleKey.length)) return false;
  if (k.startsWith(titleKey)) {
    const ext = k.length - titleKey.length;
    return ext === 0 || ext <= (maxExtend ?? Math.max(24, Math.ceil(titleKey.length * 0.3)));
  }
  return titleKey.startsWith(k);
}

// 在页面行中找 title 落点；返回行号（相对 lines）或 -1。
// 两段式：先全页找键完全相等的行，找不到才退回前缀模糊。
// 单遍 keyMatch 会让前缀标题遮蔽长标题（B-18：Schedule-A 术语表页 4，
// "Card Product ID"/"Card Product Information" 扫描时先命中前缀行
// "Card Product" → usedLines 冲突 → unmatched → 页顶兜底空壳章）。
function findLine(lines, titleKey) {
  for (let i = 0; i < lines.length; i++) {
    if (keyify(lines[i]) === titleKey) return i;
  }
  for (let i = 0; i < lines.length; i++) {
    if (keyMatch(lines[i], titleKey)) return i;
  }
  return -1;
}

// 返回 { md, stats: { tocEntries, inserted, byExact, byAdjacent, byPageTop, unmatched, tocPages, depthFiltered } }
// opts.tocDepth > 0 时按目录条目深度过滤：编号前缀 `6` → 1 层、`6.3` → 2 层、`6.3.1` → 3 层；
// 无编号条目按 TOC 行缩进分层（缩进 > 已编号一层条目的基准缩进 → 视为深层 2）。
// opts.forceScan=true 时全部条目走单调标题扫描（逻辑页路径），完全不做页码算术——
// 适用于汇编卷（FISC 概要设计规格书系统00 全文卷：主规范与附件各自重印、各自编页，
// 目录页码指向子文档页码而非物理 PDF 页，任何常量偏移都不成立）。
// v2：outline 驱动标题插入（analyzed 流水线 S3）——PDF outline 条目自带精确页码与层级，
// 不做目录页正则、不做正文反查（P1 实测：反查 97/141 vs outline 145/145）。
// 标题文本命中页面头部行时原位升级（避免标题与正文重复），否则插在页锚之后；
// 同页多条目按文档顺序堆叠。层级直接用 outline depth（不因 max-level 压扁——
// 压扁就是当年 flat 化信息损失的复刻）；max-level 只影响 pickBoundaries 切分。
function headingizeFromOutline(md, entries, opts = {}) {
  const empty = { outlineEntries: entries.length, inserted: 0, replaced: 0, unmatched: 0, skippedNoAnchor: 0 };
  const lines = md.split(/\r?\n/);
  const pages = [];
  lines.forEach((line, i) => {
    const m = line.match(ANCHOR_RE);
    if (m) pages.push({ n: Number(m[1]), start: i });
  });
  if (!pages.length) return { md, stats: { ...empty, inserted: 0 }, insertedKeys: new Set() };
  pages.forEach((p, i) => { p.end = i + 1 < pages.length ? pages[i + 1].start : lines.length; });
  const byPage = new Map(pages.map((p) => [p.n, p]));

  const insertedKeys = new Set();
  const replacements = [];
  const insertAt = new Map();
  let inserted = 0;
  let replaced = 0;
  let fuzzy = 0;
  let unmatched = 0;
  let skippedNoAnchor = 0;
  for (const e of entries) {
    const title = cleanTitle(String(e.title || ''));
    if (title.length < 3) { unmatched++; continue; }
    const p = e.page == null ? undefined : byPage.get(Number(e.page));
    if (!p) { skippedNoAnchor++; continue; }
    const level = Math.min(Math.max(1, Number(e.depth) || 1), 6);
    const heading = `${'#'.repeat(level)} ${title}`;
    const tKey = keyify(title);
    // B-21 备用键：outline 标题带编号前缀而正文标题没有（MinerU 转换把 d3 节号留在
    // outline 里但正文 `## Basic Requirements` 丢失 `2.2.1`），精确匹配整行失败 →
    // 全部堆插页首 → 每节正文后移一章（Part-V-Communication-Interface round-1 M1/M2）。
    // 备用键只在整行键完全相等时使用（不做前缀模糊，短键如 References 的正文
    // 误命中风险不可控）。
    const altKey = keyify(title.replace(/^\d+(?:\.\d+)*\s+/, ''));
    let hit = -1;
    // 全页块搜索标题行（G-1-01：章标题常在页中部，仅看页首会让标题之前
    // 的同页内容被扫进下一章——905 CSV 表实例）。
    // 目的地页找不到时回搜前一页：章节 opener 常在上一页底部而 outline
    // 目的地页码指向内容首页（910 实例：opener p129 底、outline 页 130）。
    const prev = byPage.get(Number(e.page) - 1);
    const winStart = prev ? prev.start + 1 : p.start + 1;
    // B-22 raw-text pass（jade schedule-definitions round-2）: 逐字相等的行优先——
    // 剥离后的真标题行保留原文（弯引号等），而正文术语引用行（Retrieval Request
    // 定义列举 "Sales Draft"）keyify 后与标题键相等但并非标题；先扫原文全等再退
    // keyify 相等，避免 outline 锚点落在更早的引用行上（真定义漂入后一章）。
    for (let i = winStart; i < p.end; i++) {
      const l = lines[i];
      if (!l) continue;
      if (l.trim() === title) { hit = i; break; }
    }
    // keyify 相等回退：B-22 raw pass 未命中才扫（不覆盖逐字命中）。
    if (hit < 0) for (let i = winStart; i < p.end; i++) {
      const l = lines[i];
      if (!l || !l.trim() || ANCHOR_RE.test(l)) continue;
      // 表格行不是标题（an6022 M-2：keyify 剥掉 | 与 √ 后 "| Message layouts | √ | √ | √ |"
      // 与标题键完全相等，扫描先命中数据行 → 原位替换吞掉表头块+首行数据）。跳过。
      if (/^\s*[|<]/.test(l)) continue;
      const k = keyify(l);
      if (k === tKey || (altKey.length >= 4 && k === altKey)) { hit = i; break; }
    }
    // B-14 行锚回退：页内无精确匹配时，做双向前缀模糊匹配（keyMatch，容忍
    // 标点/空白/单复数差异）。短键（<8）禁用模糊——纯数字或单词短标题的正文
    // 误命中风险大于收益。命中即原位替换，避免同页兄弟标题全部堆插页首
    // （pin-blocks 实例：p21 五标题连排 + 5 空壳章）。
    if (hit < 0 && tKey.length >= 8) {
      for (let i = winStart; i < p.end; i++) {
      const l = lines[i];
      if (!l || !l.trim() || ANCHOR_RE.test(l)) continue;
      if (/^\s*[|<]/.test(l)) continue;
      if (keyMatch(l, tKey)) { hit = i; fuzzy++; break; }
    }
    }
    if (hit >= 0) {
      replacements.push({ lineIndex: hit, heading });
      replaced++;
    } else {
      const arr = insertAt.get(p.start + 1) || [];
      arr.push(heading);
      insertAt.set(p.start + 1, arr);
      inserted++;
    }
    insertedKeys.add(tKey);
  }
  replacements.sort((a, b) => b.lineIndex - a.lineIndex);
  for (const r of replacements) lines.splice(r.lineIndex, 1, r.heading);
  const anchors = [...insertAt.keys()].sort((a, b) => b - a);
  for (const idx of anchors) lines.splice(idx, 0, ...insertAt.get(idx));
  const stats = { outlineEntries: entries.length, inserted, replaced, fuzzyMatched: fuzzy, unmatched, skippedNoAnchor };
  return { md: lines.join('\n'), stats, insertedKeys };
}

export function headingize(md, opts = {}) {
  // outline 优先（v2）：条目来自 PDF outline 快照（analyzed/.../outline.yaml），
  // 完全绕过目录页解析与正文反查
  if (Array.isArray(opts.outline) && opts.outline.length > 0) {
    return headingizeFromOutline(md, opts.outline, opts);
  }
  const forceScan = opts.forceScan === true;
  const empty = { tocEntries: 0, inserted: 0, byExact: 0, byAdjacent: 0, byPageTop: 0, byScan: 0, unmatched: 0, tocPages: [], depthFiltered: 0, indexSkipped: 0, mergedTocLines: 0 };
  const lines = md.split(/\r?\n/);
  const pages = []; // { n, start, end } 行区间（含锚行）
  lines.forEach((line, i) => {
    const m = line.match(ANCHOR_RE);
    if (m) pages.push({ n: Number(m[1]), start: i });
  });
  if (pages.length === 0) return { md, stats: empty };
  pages.forEach((p, i) => { p.end = i + 1 < pages.length ? pages[i + 1].start : lines.length; });

  const isTocPage = (p) => {
    let hits = 0;
    for (let i = p.start + 1; i < p.end; i++) {
      const m = lines[i].match(TOC_ENTRY_RE);
      if (m && cleanTitle(m[1]).length >= 3) hits++;
    }
    return hits >= 3;
  };

  // 目录区 = 从首个目录页起、间隔 ≤ maxGap 的连续目录页带；且首目录页须在前 20% 内
  const firstTocIdx = pages.findIndex(isTocPage);
  if (firstTocIdx < 0 || firstTocIdx > pages.length * 0.2) return { md, stats: empty };
  const maxGap = 3; // 目录页带是连续的；间隔过大即视为正文中的伪目录行
  const tocPages = [pages[firstTocIdx]];
  for (let j = firstTocIdx + 1; j < pages.length; j++) {
    if (pages[j].n - tocPages[tocPages.length - 1].n > maxGap) break;
    if (isTocPage(pages[j])) tocPages.push(pages[j]);
  }
  const lastTocPage = tocPages[tocPages.length - 1].n;

  let indexSkipped = 0;
  let exampleSkipped = 0;
  let mergedLines = 0;
  const rawEntries = []; // { title, page, logical, depth }
  for (const p of tocPages) {
    for (let i = p.start + 1; i < p.end; i++) {
      // 折叠行二次切分先行：一条物理行携带多个点线页码条目时，逐条目展开后再走
      // 单条目管线。入口有二：(a) TOC_ENTRY_RE 整行命中但 title 内嵌条目；
      // (b) 折叠行超长（>140 标题上限）导致 TOC_ENTRY_RE 整行失配——此时按
      // "行尾点线页码" 锚切分（jcb apple-pay 2.2/3.1 折叠行实例，整行 ~190 字符）。
      const raw = lines[i];
      const m = raw.match(TOC_ENTRY_RE);
      const tail = m ? null : raw.match(LINE_TOC_TAIL_RE);
      if (!m && !tail) continue;
      const merged = m
        ? splitMergedTocLine(m[1], m[2])
        : splitMergedTocLine(raw.slice(0, tail.index), tail[1]);
      if (merged) mergedLines++;
      const pairs = (merged || [{
        title: cleanTitle(m ? m[1] : raw.slice(0, tail.index)),
        page: m ? m[2] : tail[1],
      }]).map((s) => ({ title: s.title, ref: s.page }));
      const indent = (m ? m[1] : raw).match(/^\s*/)[0].length;
      for (const { title, ref } of pairs) {
        if (title.length < 3) continue;
        const num = title.match(/^(\d+(?:\.\d+)*)\s/);
        const numDepth = num ? num[1].split('.').length : 0;
        const logical = ref.includes('-') ? ref : null;
        // 页眉/页脚伪条目：目录页自身的页眉（"…系統  V17"）也满足 dot/空格分隔 + 尾部
        // [A-Za-z]?\d 形态（V 当字母、17 当页码），Number() 得 NaN。NaN 条目在 forceScan
        // 下会把正文页眉行误升级为章节标题（FISC 实例：4 个 ms31… 假边界章）。
        if (!logical && Number.isNaN(Number(ref))) continue;
        // List of Figures/Tables 的索引条目（"Figure 2-1. ..." / "Table 3-4 ..."）：
        // 它们指向插图/表格题注而非章节标题，混入会污染 unmatched 统计，且标题扫描
        // 模式下可能把正文题注行误升级为章节标题（标题壳章）。按条目名排除。
        if (/^(figure|table|fig\.?)\s*\d/i.test(title)) { indexSkipped++; continue; }
        // 规格正文/目录示例行过滤（audit 2026-09-18 P1-6）：deck 类规范的目录会逐字
        // 收录示例文件名/模板行为条目（generic TOC example：目录列出
        // `filename: bulkenroll_bankx_011223_0_resp.csv`，切出示例章 018/020-022 且
        // 同名 slug 重复）。三特征：文件后缀 token / filename: 前缀 / ≥2 个下划线连字符 token。
        if (/\b[a-z0-9_]+\.(csv|txt|json|xml|log|dat)\b/i.test(title) ||
            /^file\s*name\s*:/i.test(title) ||
            /[a-z0-9]+(?:_[a-z0-9]+){2,}/.test(title)) { exampleSkipped++; continue; }
        rawEntries.push({ title, page: logical ? null : Number(ref), logical, numDepth, indent });
      }
    }
  }
  const tocDepth = Number(opts.tocDepth) || 0;
  let entries = rawEntries;
  let depthFiltered = 0;
  if (tocDepth > 0 && rawEntries.length) {
    const numberedDepth1 = rawEntries.filter((e) => e.numDepth === 1);
    const baseIndent = numberedDepth1.length ? Math.min(...numberedDepth1.map((e) => e.indent)) : 0;
    entries = rawEntries.filter((e) => {
      const depth = e.numDepth > 0 ? e.numDepth : e.indent > baseIndent + 1 ? 2 : 1;
      if (depth > tocDepth) { depthFiltered++; return false; }
      return true;
    });
  }
  const pageByN = new Map(pages.map((p) => [p.n, p]));
  const pending = []; // { lineIndex, heading }
  const stats = { tocEntries: rawEntries.length, inserted: 0, byExact: 0, byAdjacent: 0, byPageTop: 0, byScan: 0, unmatched: 0, duplicateSkipped: 0, tocPages: tocPages.map((p) => p.n), depthFiltered, indexSkipped, exampleSkipped, mergedTocLines: mergedLines };
  if (entries.length < 3) return { md, stats: { ...empty, tocEntries: rawEntries.length, depthFiltered, tocPages: tocPages.map((p) => p.n), indexSkipped, exampleSkipped, mergedTocLines: mergedLines } };
  // 逻辑页码条目（`3-1` 章-页，物理页号未知）用单调标题扫描：TOC 顺序即文档顺序，
  // 从目录区末尾起向后找首个键匹配行；命中后扫描游标推进到该行之后。
  const lastTocPageObj = tocPages[tocPages.length - 1];
  let scanFrom = lastTocPageObj.end;
  // 页码口径修复：部分手册(generic manuals)的目录页码是**正文相对页**，
  // 即 物理页 = 目录页码 + 常量偏移，而非物理 PDF 页。若照物理页查找，几乎全部条目会
  // 失配并退化为页顶兜底，切出大量"有标题无正文"的空章（CC-UM 实例：253 条目仅 9 条
  // 精确命中、226 条兜底、24 个空章）。
  // 做法：对候选偏移做小范围扫描，选"能让最多条目在 toc+offset 页上命中标题"的偏移，
  // 再整体平移。此扫描无条件尝试，由下面的判据决定是否采用——早期的
  // "先判断物理页顺序是否单调"前置门不可靠（宽松命中判据下 CM/CDM/CEDC/CFCM/CC-DP
  // 全被误判为顺序正常，实测其最优偏移可把命中数提高 10-50 倍）。
  // 实测收益（base -> offset 命中数 / 目录条目数）：
  //   CC-UM  9->230/253 (off 8)   CM 5->142/177 (off 7)    CDM-UM 5->117/142 (off 6)
  //   CEDC   1->47/50  (off 4)    CFCM-UM 6->62/69 (off 4) CC-DP 4->213/324 (off 10)
  //   CDM-DP 6->118/132(off 6)    CFCM-DP 5->71/78 (off 4) CL-DP 4->91/123 (off 6)
  const scoreWithOffset = (off) => {
    let n = 0;
    for (const e of entries) {
      if (e.page === null || e.page <= lastTocPage) continue;
      const tk = keyify(e.title);
      if (tk.length < 4) continue;
      const p = pageByN.get(e.page + off);
      if (!p) continue;
      if (findLine(lines.slice(p.start + 1, p.end), tk) >= 0) n += 1;
    }
    return n;
  };
  {
    if (forceScan) {
      // forceScan：不做偏移扫描（页码算术对汇编卷无意义）
    } else {
    const base = scoreWithOffset(0);
    let bestOff = 0;
    let bestScore = base;
    for (let off = 2; off <= 40; off++) {
      const s = scoreWithOffset(off);
      if (s > bestScore) { bestScore = s; bestOff = off; }
    }
    if (bestOff !== 0 && bestScore >= 10 && bestScore >= base * 1.2) {
      const runners = [];
      for (let off = 2; off <= 40; off++) if (off !== bestOff) runners.push(scoreWithOffset(off));
      const second = runners.length ? Math.max(...runners) : 0;
      // 采用判据（四重）：绝对命中>=10、相对原口径提升>=20%、明显优于次优（>=1.5 倍），
      // 且**命中数须超过目录条目的一半**——最后一条排除"偏移虽略优但仍大量兜底"的误用
      // （实测 direct-pif-question-guide：off=3 只有 15 命中却有 20 条兜底）。
      // 次级候选通常只有夺冠者的 ~10%（CC-DP 213 vs 24），故用"绝对优势"而非固定比例。
      const eligible = entries.filter((e) => e.page !== null && e.page > lastTocPage).length;
      if (bestScore >= Math.max(second * 1.5, 10) && bestScore >= eligible * 0.5) {
        for (const e of entries) if (e.page !== null) e.page += bestOff;
        stats.pageOffset = bestOff;
      }
    }
    }
  }
  // 实际插入的标题规范化键集合：供 split-chapters 区分"结构标题"与
  // "源码行本身长得像标题"的正文（安装手册里的 shell 命令注释）。
  const insertedKeys = new Set();
  const usedLines = new Set();
  // 同一标题可能被多个 TOC 条目命中同一行（目录重排/索引页重复列条目）。
  // 首个条目已把该行升级为标题，后续重复条目必须按"同一目标"跳过：
  // 若按普通冲突处理会先被计为 unmatched，再由兜底分支插入一条裸标题，
  // 与真正的 "# <原文行>" 标题在同一位置重复。
  const claimed = new Map(); // key -> lineIndex
  for (const e of entries) {
    if (!forceScan && e.page !== null && e.page <= lastTocPage) continue; // 指向目录区自身：跳过（forceScan 下页码不可信，不据此跳过）
    const key = keyify(e.title);
    if (key.length < 4) { stats.unmatched++; continue; }
    let abs = -1; let how = null;
    if (e.logical !== null || forceScan) {
      // 单调扫描：优先命中"整行即标题"的行。标题常被 pdftotext 折行，若放宽为前缀匹配
      // 会命中以标题开头的**正文段落**，从而把正文首句并入标题（CC-UM 实例：
      // "Major System Files   The system is organised and operationally controlled..."）。
      const titleKey = keyify(e.title);
      // 标题在正文里常被折行，因此不能要求整行相等；但放宽到"任意前缀匹配"又会命中以
      // 标题开头的正文段落。折中：按标题**完整键**前缀匹配，并允许该行比标题多出极少量
      // 字符（折行/标点差异）。实测 CC-UM：干净标题行 extra=0，正文合并行 extra=51-55，
      // 故阈值取 12 可清晰分开两类。
      let fallback = -1;
      for (let i = scanFrom; i < lines.length; i++) {
        const t = lines[i].trim();
        if (SOURCE_HEADING_LIKE_RE.test(t)) continue;
        const k = keyify(t);
        if (k === titleKey) { abs = i; how = 'scan'; break; }
        if (fallback < 0 && k.startsWith(titleKey) && k.length - titleKey.length <= 12) fallback = i;
      }
      if (abs < 0 && fallback >= 0) { abs = fallback; how = 'scan'; }
      if (abs >= 0) scanFrom = abs + 1;
    } else {
      const target = pageByN.get(e.page);
      if (!target) { stats.unmatched++; continue; }
      let hit = null;
      for (const cand of [target, pageByN.get(e.page + 1), pageByN.get(e.page - 1)]) {
        if (!cand) continue;
        const rel = findLine(lines.slice(cand.start + 1, cand.end), key);
        if (rel >= 0) { hit = { page: cand, rel }; how = cand === target ? 'exact' : 'adjacent'; break; }
      }
      if (hit) abs = hit.page.start + 1 + hit.rel;
    }
    if (abs >= 0) {
      if (usedLines.has(abs)) {
        // 同一条目重复出现且指向同一行 → 幂等跳过；指向不同行 → 真冲突
        if (claimed.get(key) === abs) { stats.duplicateSkipped++; continue; }
        stats.unmatched++;
        continue;
      }
      usedLines.add(abs);
      claimed.set(key, abs);
      const level = titleLevel(e.title);
      pending.push({ lineIndex: abs, heading: `${'#'.repeat(level)} ${lines[abs].trim()}` });
      insertedKeys.add(keyify(lines[abs].trim().replace(/^#{1,6}\s+/, '')) || key);
      stats.inserted++;
      if (how === 'exact') stats.byExact++; else if (how === 'adjacent') stats.byAdjacent++; else stats.byScan++;
    } else if (e.logical !== null || forceScan) {
      // 扫描路径未命中：宁可 unmatched（诚实缺口），绝不退回页码算术兜底——
      // forceScan 的前提就是页码不可信，页顶兜底只会制造错位章。
      stats.unmatched++;
    } else {
      const target = pageByN.get(e.page);
      // 兜底：插入目标页顶部（跳过页锚与空行后的第一条正文）。
      // 落点必须避开"源码本身就长得像 markdown 标题"的行（如安装手册里以 `#` 开头的
      // shell 命令注释）：把兜底标题插到这类行之上，会让它们也变成标题，从而切出
      // 标题壳章(generic installation-manual example)。
      let at = target.start + 1;
      while (at < target.end && (lines[at].trim() === '' || SOURCE_HEADING_LIKE_RE.test(lines[at].trim()))) at++;
      if (at >= target.end) at = Math.min(target.start + 1, target.end - 1);
      if (SOURCE_HEADING_LIKE_RE.test(lines[at]?.trim() ?? '')) { stats.unmatched++; continue; }
      pending.push({ lineIndex: at, heading: `${'#'.repeat(titleLevel(e.title))} ${e.title}` });
      insertedKeys.add(key);
      stats.inserted++;
      stats.byPageTop++;
    }
  }
  // 从后往前插入，避免行号偏移
  pending.sort((a, b) => b.lineIndex - a.lineIndex);
  for (const it of pending) lines.splice(it.lineIndex, 0, it.heading);

  // 正文 h1 pass：独立 "Chapter N"/"Appendix A" 行升级为 h1（不依赖 TOC 条目）
  let bodyH1 = 0;
  for (let i = 0; i < lines.length; i++) {
    if (BODY_H1_RE.test(lines[i].trim())) { lines[i] = `# ${lines[i].trim()}`; bodyH1++; }
  }
  stats['body-h1'] = bodyH1;

  return { md: lines.join('\n'), stats, insertedKeys };
}
