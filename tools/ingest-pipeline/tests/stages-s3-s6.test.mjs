// tests/stages-s3-s6.test.mjs — S3 strip/sidecar, S5 summary flow, S6 gate (offline fakes).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { stripMineruHeadings, parseChapterFrontmatter, run as s3 } from '../src/core/stages/s3-split.mjs';
import { run as s5 } from '../src/core/stages/s5-summaries.mjs';
import { run as s6 } from '../src/core/stages/s6-gate.mjs';
import { writeYamlFile, readYamlFile } from '../src/config.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const PKG_ROOT = path.resolve(import.meta.dirname, '..');
// 审计 A-4：S3 用内置 mini fixture（pilot 前 4 个 outline 条目的合成切片）驱动真子进程，
// 不再依赖 live corpus——pilot 重转换曾让 '57 chapters' 断言以难懂方式碎掉。
const MINI = path.join(import.meta.dirname, 'fixtures', 's3-mini');

test('S3 helpers: mineru heading strip and frontmatter parse', () => {
  // B-11 contract: without outline titles, unmatched headings are demoted to body
  // text (their wording survives), never dropped wholesale.
  const { text, removed, demoted } = stripMineruHeadings('# Title\nbody\n## Sub\nmore');
  assert.equal(text, 'Title\nbody\nSub\nmore');
  assert.equal(removed, 0);
  assert.equal(demoted, 2);
  // outline-matched headings demote with text kept (B-21: headingize re-anchors them
  // in place; dropping the line forced page-top stacking -> bodies one chapter late).
  // Match is PAGE-SCOPED: on-range outline hits demote (text survives); the same text
  // outside the outline entry's page range demotes as an ordinary unmatched heading.
  const withTitles = stripMineruHeadings(
    '<a id="pdf-page-7"></a>\n# 1.2.1 Position\n## FAQ: how many cards?\nbody\n'
    + '<a id="pdf-page-8"></a>\n## 1.2.1 Position\nbody-8',
    { titles: new Map([['1.2.1 position', [{ page: 7, pageEnd: 7 }]]]) },
  );
  assert.equal(withTitles.text.includes('FAQ: how many cards?'), true);
  assert.equal(withTitles.text.includes('body-8'), true);
  assert.equal((withTitles.text.match(/1\.2\.1 Position/g) || []).length, 2, 'B-21: outline-matched heading text survives demote');
  assert.equal(withTitles.removed, 0);
  assert.equal(withTitles.demoted, 3);
  // entries without page info keep the wildcard text-match behavior
  const wildcard = stripMineruHeadings('## 1.2.1 Position\nbody', {
    titles: new Map([['1.2.1 position', [{ page: null }]]]),
  });
  assert.equal(wildcard.removed, 0);
  assert.equal(wildcard.demoted, 1);
  assert.equal(wildcard.text.includes('1.2.1 Position'), true);
  // chrome: repeated running headers and pure page numbers drop even unmatched.
  const chrome = stripMineruHeadings('## HEADING\na\n## HEADING\nb\n## HEADING\nc\n## 12\nd');
  assert.equal(chrome.text, '\na\n\nb\n\nc\n\nd');
  assert.equal(chrome.removed, 4);
  assert.equal(chrome.demoted, 0);
  // chrome needs the TOP-ZONE signature when anchors exist: the same text recurring
  // in the first 25% of >=3 pages is a running header (drop); a heading repeating
  // mid-page on different pages ("To participate" class) is demoted, not dropped.
  const anchored = stripMineruHeadings(
    '<a id="pdf-page-1"></a>\n## HEADING\nbody\nbody\n## To participate\nbody-a\n'
    + '<a id="pdf-page-2"></a>\n## HEADING\nbody\nbody\n## To participate\nbody-b\n'
    + '<a id="pdf-page-3"></a>\n## HEADING\nbody\nbody\n## To participate\nbody-c\n'
  );
  assert.equal(anchored.text.includes('To participate'), true);
  assert.equal((anchored.text.match(/HEADING/g) || []).length, 0);
  // chrome also needs TOP-ZONE DOMINANCE: a section label repeating 7x with only 3
  // page-top occurrences (nccc "欄位屬性" x60 @13% class) demotes even though it
  // touches the top zone of >=3 pages; a 3/3 page-top header still drops.
  const dominated = stripMineruHeadings(
    '<a id="pdf-page-1"></a>\n## Field Attr\nt\n## Field Attr\nt\n## Field Attr\nt\n'
    + '<a id="pdf-page-2"></a>\n## Field Attr\nt\n## Field Attr\nt\n'
    + '<a id="pdf-page-3"></a>\n## Field Attr\nt\n## Field Attr\nt\n'
  );
  assert.equal((dominated.text.match(/Field Attr/g) || []).length, 7, 'low top-zone ratio keeps every occurrence');
  assert.equal(dominated.demoted, 7);
  assert.equal(dominated.removed, 0);
  // promote-structural (B-16): demoted lines matching Chapter/Appendix patterns
  // re-enter as level-1 headings so --levels can cut on them (docs whose bookmark
  // tree ends before the real chapters — MIIG-2023 outline ends p415, headings to p470)
  const promo = stripMineruHeadings('## Chapter 6 Payload Account Reference (PAR)\nbody\n## Appendix C Data Elements\nmore', { promoteStructural: true });
  assert.equal(promo.text, '# Chapter 6 Payload Account Reference (PAR)\nbody\n# Appendix C Data Elements\nmore');
  assert.equal(promo.promoted, 2);
  assert.equal(promo.demoted, 0);
  const noPromo = stripMineruHeadings('## Chapter 6 Payload Account Reference (PAR)\nbody', {});
  assert.equal(noPromo.text, 'Chapter 6 Payload Account Reference (PAR)\nbody');
  assert.equal(noPromo.promoted, 0);
  // promote-patterns (B-14/CVSMSI variant): per-target regex list promotes non-outline
  // section titles the chrome path would otherwise demote (On-line Transactions /
  // Operator Instructions swallowed by a mega-chunk in CVSMSI)
  const pat = stripMineruHeadings('## On-line Transactions\nbody\n## Operator Instructions\nmore\n## Other Section\nx', {
    promotePatterns: ['^on-line transactions$', '^operator instructions$'],
  });
  assert.equal(pat.text, '# On-line Transactions\nbody\n# Operator Instructions\nmore\nOther Section\nx');
  assert.equal(pat.promoted, 2);
  const fm = parseChapterFrontmatter('---\ntitle: "My Chapter"\nsource: x.md\npages: 12-34\nsha256: abc\n---\nbody');
  assert.equal(fm.title, 'My Chapter');
  assert.equal(fm.pages, '12-34');
  assert.equal(parseChapterFrontmatter('no frontmatter'), null);
  // B-17: 未加引号的 12-hex 形如 5006508165e2 是 YAML 浮点，必须按原始文本读回
  const floaty = parseChapterFrontmatter('---\ntitle: "x"\nsource: x.md\npages: 1-2\nsha256: 5006508165e2\n---\nbody');
  assert.equal(floaty.sha256, '5006508165e2');
  const quoted = parseChapterFrontmatter('---\ntitle: "x"\nsource: x.md\npages: 1-2\nsha256: "073044885e58"\n---\nbody');
  assert.equal(quoted.sha256, '073044885e58');
});

test('split-chapters --levels: multi-level outline cuts at every listed depth (B-15)', async () => {
  // B-15 (CC-DP 2026-10-22): the single-level boundary semantic (--level 3) treats
  // d1 section headers and d2 program chapters as plain text — a 77-page
  // Files-and-Records region folded into three inherited-name mega-chunks.
  // --levels 1,2,3 cuts at every listed depth.
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const pexec = promisify(execFile);
  const os = await import('node:os');
  const dir = await (await import('node:fs/promises')).mkdtemp(path.join(os.tmpdir(), 'split-levels-'));
  const mdPath = path.join(dir, 'in.md');
  const outDir = path.join(dir, 'out');
  await writeFile(mdPath, [
    '# Section A', 'body', '## Program A1', 'body', '### Detail A1a', 'body',
    '## Program A2', 'body', '# Section B', 'body', '## Program B1', 'body', '',
  ].join('\n'));
  await pexec('node', [
    path.join(PKG_ROOT, 'lib', 'split-chapters.mjs'),
    '--in', mdPath, '--out', outDir, '--headingize', '--levels', '1,2',
  ], { cwd: REPO_ROOT, timeout: 60000 });
  const files = (await (await import('node:fs/promises')).readdir(path.join(outDir, 'chapters'))).filter((f) => f.endsWith('.md')).sort();
  assert.equal(files.length, 5, 'section + program chapters both cut, detail level skipped');
  assert.deepEqual(files.map((f) => f.replace(/^\d+-/, '')), [
    'section-a.md', 'program-a1.md', 'program-a2.md', 'section-b.md', 'program-b1.md',
  ]);
});

test('split-chapters regression: a line longer than max-bytes must not stall the chunk loop', async () => {
  // Bug (fixed 2026-10-16): when one line exceeds --max-bytes the byte scan set
  // end = start, so `start = end` never advanced — an infinite loop appending
  // empty chunks until OOM (MinerU rendered a 232KB dash-filled table cell as a
  // single line). The fix forces forward progress; the oversized line becomes its
  // own chunk (flagged oversized-chapter downstream).
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const pexec = promisify(execFile);
  const os = await import('node:os');
  const dir = await (await import('node:fs/promises')).mkdtemp(path.join(os.tmpdir(), 'split-oversized-'));
  const mdPath = path.join(dir, 'in.md');
  const outDir = path.join(dir, 'out');
  const giant = '      <td colspan="9">' + '-'.repeat(230000);
  await writeFile(mdPath, `# Chapter 1\n\nbody\n\n${giant}\n\n# Chapter 2\n\nmore\n`);
  await pexec('node', [
    path.join(PKG_ROOT, 'lib', 'split-chapters.mjs'),
    '--in', mdPath, '--out', outDir, '--headingize', '--max-lines', '800',
  ], { cwd: REPO_ROOT, timeout: 60000, env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=768' } });
  const files = (await (await import('node:fs/promises')).readdir(path.join(outDir, 'chapters'))).filter((f) => f.endsWith('.md'));
  assert.ok(files.length >= 3 && files.length < 100, `bounded chapter count, got ${files.length}`);
  const bodies = await Promise.all(files.map((f) => readFile(path.join(outDir, 'chapters', f), 'utf8')));
  assert.ok(bodies.some((b) => b.length > 200000), 'the oversized line survives as its own chunk');
}, { timeout: 90000 });

test('S3: full stage strips, delegates to split-chapters subprocess, writes sidecars', async () => {
  // mini fixture（pilot 切片）：真子进程路径，但仓库数据演进不再影响本测试
  const convFull = path.join(MINI, 'full.md');
  const outlineSrc = path.join(MINI, 'outline.yaml');
  const ctx = await makeCtx({
    config: { models: { classifier: {} }, images: {}, pipeline: { split: { level: 3, 'max-level': 5, 'max-lines': 800, 'max-bytes': 60000 } } },
  });
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  const { copyFile } = await import('node:fs/promises');
  await copyFile(convFull, path.join(ctx.outDir, 'conversion', 'full.md'));
  await copyFile(outlineSrc, path.join(ctx.outDir, 'outline.yaml'));
  const res = await s3(ctx);
  assert.deepEqual(res, {});
  const chapters = (await (await import('node:fs/promises')).readdir(path.join(ctx.outDir, 'split', 'chapters'))).filter((f) => f.endsWith('.md'));
  // mini fixture 是 pilot 前 4 个 outline 条目的确定性切片：章数由切片决定
  // 固定夹具的确定性行为：4 outline 条目 → Contents 页被 v2 结构源消费 + headingize
  // 剥 mineru 标题后合并 → 2 章（001-preamble + 002-手册标题章）
  assert.equal(chapters.length, 2, 'mini fixture splits to 2 chapters deterministically');
  const sidecar = await readYamlFile(path.join(ctx.outDir, 'split', 'chapters', '002-acme-resolve-online-arol-reference-manual.yaml'));
  assert.equal(sidecar.seq, 2);
  assert.equal(sidecar['ai-status'], 'split');
  assert.ok(sidecar.source.pages[0] >= 1);
  assert.match(sidecar.source.sha256, /^[0-9a-f]{12}$/);
}, { timeout: 120000 });

test('S5: chapter summaries + document summary, EN guard, call count = chapters + 1', async () => {
  const ctx = await makeCtx({
    providers: fakeProviders({
      replies: {
        complete: (call) => {
          if (call.userData.includes('Chapter title:')) {
            return 'title: T\nsummary: A quiet English summary.\nkeywords: [alpha, beta]';
          }
          return '# Document Summary — Demo\n\n## Overview\nEnglish overview text.';
        },
      },
    }),
    config: { models: { classifier: {}, arbiter: {} }, pipeline: { summaries: { 'chapter-max-chars': 5000, 'trivial-max-chars': 0, 'first-pages': 1 } }, images: {} },
  });
  // two tiny chapters
  const chDir = path.join(ctx.outDir, 'split', 'chapters');
  await mkdir(chDir, { recursive: true });
  for (const [name, pages] of [['001-a.md', '3-4'], ['002-b.md', '5-9']]) {
    await writeFile(path.join(chDir, name), `---\ntitle: "${name}"\nsource: s\npages: ${pages}\nsha256: deadbeefcafe\n---\nChapter body of ${name}.`);
    await writeYamlFile(path.join(chDir, name.replace(/\.md$/, '.yaml')), {
      seq: Number(name.slice(0, 3)), file: name, title: name, source: { pages: [3, 4], sha256: 'x' }, 'ai-status': 'split',
    });
  }
  // 1-page input pdf for first-pages
  const { buildPdf } = await import('./helpers/build-pdf.mjs');
  const pdfPath = path.join(ctx.outDir, 'in.pdf');
  await writeFile(pdfPath, buildPdf({ pages: [{ text: 'First page text' }], outline: [] }));
  ctx.input = pdfPath;

  await s5(ctx);
  const sidecar = await readYamlFile(path.join(chDir, '001-a.yaml'));
  assert.equal(sidecar.summary, 'A quiet English summary.');
  assert.deepEqual(sidecar.keywords, ['alpha', 'beta']);
  assert.equal(sidecar['ai-status'], 'summarized');
  const document = await readYamlFile(path.join(ctx.outDir, 'document.yaml'));
  assert.equal(document['chapter-count'], 2);
  assert.equal(document['chapter-index'][1].file, 'chapters/002-b.md');
  assert.ok(document['non-english-outputs'].length === 0);
  const summaryMd = await readFile(path.join(ctx.outDir, 'summary.md'), 'utf8');
  assert.match(summaryMd, /# Document Summary — Demo/);
  assert.match(summaryMd, /## Chapter Summaries/);
});

const DOC_SUMMARY = '# Document Summary — Demo\n\n## Overview\nEnglish overview text.\n\n## Key Content\n- point a\n\n## Reading Notes\n- note b';

test('S5: oversized chapter is truncated and flagged', async () => {
  const ctx = await makeCtx({
    providers: fakeProviders({
      replies: {
        complete: (call) => (call.userData.includes('Per-chapter summaries')
          ? DOC_SUMMARY
          : 'title: T\nsummary: Short.\nkeywords: []'),
      },
    }),
    config: { models: { classifier: {}, arbiter: {} }, pipeline: { summaries: { 'chapter-max-chars': 10, 'first-pages': 1 } }, images: {} },
  });
  const chDir = path.join(ctx.outDir, 'split', 'chapters');
  await mkdir(chDir, { recursive: true });
  await writeFile(path.join(chDir, '001-big.md'), '---\ntitle: big\npages: 1-2\nsha256: x\n---\n' + 'word '.repeat(100));
  await writeYamlFile(path.join(chDir, '001-big.yaml'), { seq: 1, file: '001-big.md', title: 'big', 'ai-status': 'split' });
  const { buildPdf } = await import('./helpers/build-pdf.mjs');
  const pdfPath = path.join(ctx.outDir, 'in.pdf');
  await writeFile(pdfPath, buildPdf({ pages: [{ text: 'x' }], outline: [] }));
  ctx.input = pdfPath;
  await s5(ctx);
  const sidecar = await readYamlFile(path.join(chDir, '001-big.yaml'));
  assert.equal(sidecar.truncated, true);
});

test('S5: trivial chapters take the mechanical path with zero LLM calls', async () => {
  let chapterCalls = 0;
  const ctx = await makeCtx({
    providers: fakeProviders({
      replies: {
        complete: (call) => {
          if (call.userData.includes('Chapter title:')) { chapterCalls++; return 'title: T\nsummary: x\nkeywords: []'; }
          return DOC_SUMMARY;
        },
      },
    }),
    config: { models: { classifier: {}, arbiter: {} }, pipeline: { summaries: { 'chapter-max-chars': 5000, 'trivial-max-chars': 400, 'first-pages': 1 } }, images: {} },
  });
  const chDir = path.join(ctx.outDir, 'split', 'chapters');
  await mkdir(chDir, { recursive: true });
  await writeFile(path.join(chDir, '001-term.md'), '---\ntitle: "Receiver"\npages: 13\nsha256: x\n---\n<a id="pdf-page-13"></a>\n**"Receiver"** means an entity that accepts transactions.\n');
  await writeYamlFile(path.join(chDir, '001-term.yaml'), { seq: 1, file: '001-term.md', title: 'Receiver', 'ai-status': 'split' });
  const { buildPdf } = await import('./helpers/build-pdf.mjs');
  const pdfPath = path.join(ctx.outDir, 'in.pdf');
  await writeFile(pdfPath, buildPdf({ pages: [{ text: 'x' }], outline: [] }));
  ctx.input = pdfPath;
  await s5(ctx);
  const sidecar = await readYamlFile(path.join(chDir, '001-term.yaml'));
  assert.equal(sidecar['ai-status'], 'mechanical');
  assert.equal(sidecar.truncated, false);
  assert.equal(chapterCalls, 0);
  assert.match(sidecar.summary, /Receiver.*means an entity that accepts transactions./);
});

test('S5: document-summary chapter block is capped for many chapters', async () => {
  let docCallLen = 0;
  const ctx = await makeCtx({
    providers: fakeProviders({
      replies: {
        complete: (call) => {
          if (call.userData.includes('Per-chapter summaries')) {
            docCallLen = call.userData.length;
            return DOC_SUMMARY;
          }
          return 'title: T\nsummary: A reasonably long English chapter summary sentence for the rollup.\nkeywords: []';
        },
      },
    }),
    config: { models: { classifier: {}, arbiter: {} }, pipeline: { summaries: { 'chapter-max-chars': 5000, 'trivial-max-chars': 0, 'first-pages': 1, 'doc-max-chars': 400, 'doc-per-chapter-chars': 50 } }, images: {} },
  });
  const chDir = path.join(ctx.outDir, 'split', 'chapters');
  await mkdir(chDir, { recursive: true });
  for (let i = 1; i <= 12; i++) {
    const name = String(i).padStart(3, '0') + '-c.md';
    await writeFile(path.join(chDir, name), `---\ntitle: "Chapter ${i} with a long descriptive title"\npages: 1-1\nsha256: x\n---\nBody ${i}`);
    await writeYamlFile(path.join(chDir, name.replace(/\.md$/, '.yaml')), { seq: i, file: name, title: `Chapter ${i} with a long descriptive title`, 'ai-status': 'split' });
  }
  const { buildPdf } = await import('./helpers/build-pdf.mjs');
  const pdfPath = path.join(ctx.outDir, 'in.pdf');
  await writeFile(pdfPath, buildPdf({ pages: [{ text: 'x' }], outline: [] }));
  ctx.input = pdfPath;
  await s5(ctx);
  assert.ok(docCallLen > 0, 'doc summary call happened');
  assert.ok(docCallLen < 3000, `doc summary input bounded, got ${docCallLen}`);
  const doc = await readYamlFile(path.join(ctx.outDir, 'document.yaml'));
  assert.equal(doc['chapter-count'], 12, 'all chapters still recorded in document.yaml');
});

// WI12 fixtures: full 64-hex sha256 of the untrimmed anchor-delimited body, never the
// 12-char sidecar hash; chars=a-b are 0-indexed offsets into that same body.
function pageHash(body) {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}
function claimEvidence(page, textHash) {
  return {
    claimKey: `claim-p${page}`,
    id: `id-p${page}`,
    statement: `fact on page ${page}`,
    status: 'confirmed',
    label: 'EXTRACTED',
    source: 'doc/split/chapters/001.md',
    compileKey: 'cp-1',
    evidence: [{ uri: `analyzed://doc/pdf-page-${page}#chars=1-5`, quote: 'Alpha', textHash }],
  };
}
async function staleFixture(ctx, { withRuling = false } = {}) {
  const body3 = '\nAlpha page three.\n';
  const body4 = '\nBeta page four.\n';
  const full = `<a id="pdf-page-3"></a>${body3}<a id="pdf-page-4"></a>${body4}`;
  // claims.yaml authored against the ORIGINAL body 3; then the source changes.
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  await writeFile(path.join(ctx.outDir, 'claims.yaml'), JSON.stringify({
    claims: [
      claimEvidence(4, pageHash(body4)),
      claimEvidence(3, pageHash(body3)),
    ],
  }), 'utf8');
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'),
    `<a id="pdf-page-3"></a>${body3}CHANGED<a id="pdf-page-4"></a>${body4}CHANGED`, 'utf8');
  await writeYamlFile(path.join(ctx.outDir, 'acceptance.yaml'), {
    status: 'accepted', rounds: [{ round: 2, verdict: 'accept', major: 0, minor: 0 }],
  });
  if (withRuling) {
    await mkdir(path.join(ctx.outDir, 'decisions'), { recursive: true });
    for (const key of ['claim-p3', 'claim-p4'])
      await writeYamlFile(path.join(ctx.outDir, 'decisions', `claim-ruling-${key}.yaml`), {
        status: 'accepted',
      });
  }
}

test('S6: stale claim hashes block acceptance with an ordered per-page rework queue', async () => {
  const ctx = await makeCtx({
    providers: fakeProviders({ decisions: [{ answers: { q_verdict: { choice: 'accept', confidence: 0.9 } } }] }),
  });
  await staleFixture(ctx);
  const res = await s6(ctx);
  assert.match(res.halt, /stale claims block S6 acceptance/);
  assert.match(res.halt, /claim-rework\.yaml/);
  // No acceptance work happened: the halt precedes acceptance.yaml (and its verdict).
  const decisions = await import('../src/core/artifacts.mjs').then((m) => m.readWorkitems(ctx.outDir));
  assert.ok(decisions.includes('claim-stale.yaml'));
  assert.equal(await readYamlFile(path.join(ctx.outDir, 'decisions', 'S6-model-verdict.yaml')).catch(() => null), null);
  const queue = await readYamlFile(path.join(ctx.outDir, 'workitems', 'claim-rework.yaml'));
  // Sorted by page then stable claim key, not by claims.yaml order (page 4 came first).
  assert.deepEqual(queue.queue.map((row) => [row.page, row.claimKey]), [[3, 'claim-p3'], [4, 'claim-p4']]);
  assert.match(queue.queue[0].uri, /^analyzed:\/\/doc\/pdf-page-3#chars=1-5$/);
  assert.match(queue.queue[0].reason, /textHash mismatch/);
});

test('S6: a recorded claim ruling allows acceptance to proceed', async () => {
  const ctx = await makeCtx({
    providers: fakeProviders({ decisions: [{ answers: { q_verdict: { choice: 'accept', confidence: 0.9 } } }] }),
  });
  await staleFixture(ctx, { withRuling: true });
  const res = await s6(ctx);
  assert.deepEqual(res, {});
  const decision = await readYamlFile(path.join(ctx.outDir, 'decisions', 'S6-model-verdict.yaml'));
  assert.equal(decision['model-verdict'], 'accept');
});

test('S6: no claims (or an empty claims file) leaves the acceptance path unchanged', async () => {
  let ctx = await makeCtx({
    providers: fakeProviders({ decisions: [{ answers: { q_verdict: { choice: 'accept', confidence: 0.9 } } }] }),
  });
  await writeYamlFile(path.join(ctx.outDir, 'acceptance.yaml'), {
    status: 'accepted', rounds: [{ round: 2, verdict: 'accept', major: 0, minor: 0 }],
  });
  assert.deepEqual(await s6(ctx), {});
  assert.equal(await readYamlFile(path.join(ctx.outDir, 'workitems', 'claim-rework.yaml')).catch(() => null), null);
  assert.equal(await readYamlFile(path.join(ctx.outDir, 'workitems', 'claim-stale.yaml')).catch(() => null), null);

  ctx = await makeCtx({
    providers: fakeProviders({ decisions: [{ answers: { q_verdict: { choice: 'accept', confidence: 0.9 } } }] }),
  });
  await writeYamlFile(path.join(ctx.outDir, 'claims.yaml'), { claims: [] });
  await writeYamlFile(path.join(ctx.outDir, 'acceptance.yaml'), {
    status: 'accepted', rounds: [{ round: 2, verdict: 'accept', major: 0, minor: 0 }],
  });
  assert.deepEqual(await s6(ctx), {});
  assert.equal(await readYamlFile(path.join(ctx.outDir, 'workitems', 'claim-rework.yaml')).catch(() => null), null);
});

test('S6: missing acceptance.yaml halts with guidance', async () => {
  const ctx = await makeCtx({});
  const res = await s6(ctx);
  assert.match(res.halt, /acceptance agent/);
});

test('S6: unreadable acceptance.yaml halts with parse message, not "missing"', async () => {
  const ctx = await makeCtx({});
  await writeFile(path.join(ctx.outDir, 'acceptance.yaml'), 'residuals:\n  - "quoted" trailing text\n', 'utf8');
  const res = await s6(ctx);
  assert.match(res.halt, /unreadable/);
  assert.doesNotMatch(res.halt, /missing/);
});

test('S6: non-accepted status halts', async () => {
  const ctx = await makeCtx({});
  await writeYamlFile(path.join(ctx.outDir, 'acceptance.yaml'), { status: 'repair', rounds: [] });
  const res = await s6(ctx);
  assert.match(res.halt, /status=repair/);
});

test('S6: accepted closes S5+S6, model agreement recorded, divergence -> workitem', async () => {
  const { writeYamlFile: wy } = await import('../src/config.mjs');
  // agreement case
  let ctx = await makeCtx({ providers: fakeProviders({ decisions: [{ answers: { q_verdict: { choice: 'accept', confidence: 0.9 } } }] }) });
  await wy(path.join(ctx.outDir, 'acceptance.yaml'), { status: 'accepted', rounds: [{ round: 2, verdict: 'accept', major: 0, minor: 1, note: 'clean' }] });
  let res = await s6(ctx);
  assert.deepEqual(res, {});
  const dec = await readYamlFile(path.join(ctx.outDir, 'decisions', 'S6-model-verdict.yaml'));
  assert.equal(dec['model-verdict'], 'accept');

  // divergence case
  ctx = await makeCtx({ providers: fakeProviders({ decisions: [{ answers: { q_verdict: { choice: 'repair', confidence: 0.7 } } }] }) });
  await wy(path.join(ctx.outDir, 'acceptance.yaml'), { status: 'accepted', rounds: [{ round: 2, verdict: 'accept', major: 0, minor: 1 }] });
  res = await s6(ctx);
  assert.deepEqual(res, {});
  const wis = await import('../src/core/artifacts.mjs').then((m) => m.readWorkitems(ctx.outDir));
  assert.ok(wis.includes('S6-verdict-divergence.yaml'));
});

test('S5: unparseable-then-fallback outputs still produce summaries', async () => {
  // sample 1: yaml with an unquoted colon inside summary -> regex fallback wins;
  // sample 2: object without summary field -> fallback extracts fields
  const replies = [
    'title: R\nsummary: The ROL report covers: scheduled runs, CSV fields.\nkeywords: [rol, csv]',
    'title: X\nkeywords: []',
    'title: Y\nsummary: plain prose summary without yaml markers\nkeywords: [k]',
  ];
  let i = 0;
  const ctx = await makeCtx({
    providers: fakeProviders({
      replies: {
        complete: (call) => (call.userData.includes('Per-chapter summaries')
          ? DOC_SUMMARY
          : replies[i++ % replies.length]),
      },
    }),
    config: { models: { classifier: {}, arbiter: {} }, pipeline: { summaries: { 'chapter-max-chars': 5000, 'trivial-max-chars': 0, 'first-pages': 1 } }, images: {} },
  });
  const chDir = path.join(ctx.outDir, 'split', 'chapters');
  await mkdir(chDir, { recursive: true });
  await writeFile(path.join(chDir, '001-a.md'), '---\ntitle: a\npages: 1-2\nsha256: x\n---\nbody a');
  await writeYamlFile(path.join(chDir, '001-a.yaml'), { seq: 1, file: '001-a.md', title: 'a', 'ai-status': 'split' });
  await writeFile(path.join(chDir, '002-b.md'), '---\ntitle: b\npages: 3-4\nsha256: x\n---\nbody b');
  await writeYamlFile(path.join(chDir, '002-b.yaml'), { seq: 2, file: '002-b.md', title: 'b', 'ai-status': 'split' });
  const { buildPdf } = await import('./helpers/build-pdf.mjs');
  const pdfPath = path.join(ctx.outDir, 'in.pdf');
  await writeFile(pdfPath, buildPdf({ pages: [{ text: 'x' }], outline: [] }));
  ctx.input = pdfPath;
  await s5(ctx);
  const a = await readYamlFile(path.join(chDir, '001-a.yaml'));
  assert.match(a.summary, /ROL report covers/);
  assert.deepEqual(a.keywords, ['rol', 'csv']);
});

test('S3: empty outline falls back to headingize TOC-regex path (no --outline)', async () => {
  const ctx = await makeCtx({
    config: { models: { classifier: {} }, images: {}, pipeline: { split: { level: 3, 'max-lines': 800 } } },
  });
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  // 12-page md: TOC on page 2 (within headingize's front-20% guard), bodies on pages 3-4
  const md = [
    '<a id="pdf-page-1"></a>', 'Title page', '',
    '<a id="pdf-page-2"></a>', 'Contents', '1. Alpha.......3', '2. Beta........4', '3. Gamma.......4', '',
    '<a id="pdf-page-3"></a>', '1. Alpha body text here', '',
    '<a id="pdf-page-4"></a>', '2. Beta body text here', '',
    '<a id="pdf-page-5"></a>', '3. Gamma body text here', '',
    ...Array.from({ length: 7 }, (_, i) => `<a id="pdf-page-${6 + i}"></a>\nfiller page ${6 + i}`),
    '',
  ].join('\n');
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'), md, 'utf8');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), { 'total-pages': 12, entries: [], stats: { entries: 0 } });
  const res = await s3(ctx);
  assert.deepEqual(res, {});
  const chapters = (await (await import('node:fs/promises')).readdir(path.join(ctx.outDir, 'split', 'chapters'))).filter((f) => f.endsWith('.md'));
  assert.ok(chapters.length >= 2, `TOC fallback should split, got ${chapters.length}: ${chapters.join(',')}`);
}, { timeout: 120000 });


test('headingize fuzzy line-anchor: near-match line replaced in page order instead of page-top stack (B-14)', async () => {
  const { headingize } = await import('../lib/headingize.mjs');
  const md = [
    'intro',
    '<a id="pdf-page-21"></a>',
    '7.7 Data Key Generation (continued)',
    'tail of 7.7 body',
    '7.8 Key Ceremony Overview',
    'faq body',
  ].join('\n');
  // outline says "7.7 Data Key Generation" on p21 — exact keyify match fails (line
  // carries the "(continued)" suffix); fuzzy prefix match must catch it in place,
  // so the next outline entry ("7.8") no longer stacks above it at page top.
  const { md: out, stats } = headingize(md, {
    outline: [
      { title: '7.7 Data Key Generation', page: 21, depth: 3 },
      { title: '7.8 Key Ceremony Overview', page: 21, depth: 3 },
    ],
  });
  const pos77 = out.indexOf('# 7.7 Data Key Generation');
  const pos78 = out.indexOf('# 7.8 Key Ceremony Overview');
  assert.ok(pos77 >= 0 && pos78 > pos77, `order broken:\n${out}`);
  assert.ok(out.indexOf('tail of 7.7 body') > pos77 && out.indexOf('tail of 7.7 body') < pos78, '7.7 tail must follow its heading');
  assert.equal(stats.fuzzyMatched, 1);
});

test('headingize findLine: exact key match wins over prefix match (B-18, Schedule-A term glossary)', async () => {
  const { headingize } = await import('../lib/headingize.mjs');
  // TOC page 2 lists "Card Product" and the longer "Card Product ID"; body page 3
  // carries the term line "Card Product" BEFORE "Card Product ID". Single-pass
  // prefix matching made the short entry claim its own line and the long entry
  // prefix-hit the same line -> usedLines conflict -> unmatched -> page-top
  // fallback shell chapter. Exact pass must land each entry on its own line.
  const md = [
    '<a id="pdf-page-1"></a>', 'Contents',
    '- "CARD PRODUCT"....2', '- "CARD PRODUCT ID"....2', '- "WALLET PROVIDER"....2', '',
    '<a id="pdf-page-2"></a>', 'prose',
    '“Card Product”', 'def product',
    '“Card Product ID”', 'def product id',
    '“Wallet Provider”', 'def wallet',
    '',
  ].join('\n');
  const { md: out, stats } = headingize(md);
  const posP = out.indexOf('## “Card Product”\n');
  const posId = out.indexOf('## “Card Product ID”');
  assert.ok(posP >= 0, 'Card Product heading missing');
  assert.ok(posId > posP, `Card Product ID not its own heading after Card Product:\n${out}`);
  assert.ok(out.includes('def product id'), 'definition body lost');
  assert.equal(stats.byPageTop, 0, 'no page-top fallback shells expected');
});

test('headingize outline: raw-text equality wins over keyify equality (B-22, jade schedule-definitions Sales Draft)', async () => {
  const { headingize } = await import('../lib/headingize.mjs');
  // Body page carries a PLAIN term-reference line "Sales Draft" (inside the
  // Retrieval Request definition's item list) BEFORE the true demoted heading
  // line "“Sales Draft”" (curly quotes, from the stripped ## heading). keyify
  // strips the quotes so the single-pass keyified scan hit the earlier
  // reference line: the Sales Draft chapter got the Retrieval Request list tail
  // and the true definition drifted into the next chapter. The raw-text pass
  // must anchor the outline entry on the verbatim title line.
  const outline = [{ title: '“Sales Draft”', depth: 1, page: 2 }];
  const md = [
    '<a id="pdf-page-1"></a>', 'TOC', '',
    '<a id="pdf-page-2"></a>', '',
    'Retrieval Request intro:',
    'Sales Draft', '',
    '“Sales Draft”',
    'The receipt which recorded a sale of goods and/or services.',
    '',
  ].join('\n');
  const { md: out, stats } = headingize(md, { outline });
  const posRef = out.indexOf('\nSales Draft\n');
  const posHead = out.indexOf('# “Sales Draft”');
  assert.ok(posHead >= 0, 'Sales Draft heading missing');
  assert.ok(posRef < posHead, `heading must anchor on the verbatim quoted line, not the earlier plain reference line:\n${out}`);
  assert.ok(out.indexOf('The receipt which recorded') > posHead, 'definition must follow its own heading');
  assert.equal(stats.replaced, 1);
});

test('headingize TOC regex: merged multi-entry TOC line splits into per-entry in-place headings (S6 round-2, batch interface guide)', async () => {
  const { headingize } = await import('../lib/headingize.mjs');
  // pdftotext folded three TOC entries into one physical line; TOC_ENTRY_RE matched
  // it as ONE entry whose title embeds "....16" page refs -> body reverse-lookup
  // failed -> page-top fallback inserted the raw TOC line as a title-only shell
  // chapter. The merged line must split into per-entry (title, page) pairs so each
  // matches its body heading in place.
  const md = [
    '<a id="pdf-page-1"></a>', 'cover', '',
    '<a id="pdf-page-2"></a>', 'Table of Contents',
    '- 4.1 OVERVIEW....16',
    '- 4.2 FILE DIRECTORY AND FILE NAME FOR GXS-EDI USER....16 4.2.1 File Directory....16 4.2.2 File Name....16',
    '- 4.5 RECORD LAYOUT....18', '',
    ...Array.from({ length: 13 }, (_, i) => `<a id="pdf-page-${3 + i}"></a>\nfiller ${3 + i}`),
    '<a id="pdf-page-16"></a>', '4.1 Overview', 'overview body',
    '4.2 File Directory and File Name for GXS-EDI User', 'gxs body',
    '4.2.1 File Directory', 'dir body',
    '4.2.2 File Name', 'name body', '',
    ...Array.from({ length: 1 }, (_, i) => `<a id="pdf-page-${17 + i}"></a>\nfiller ${17 + i}`),
    '<a id="pdf-page-18"></a>', '4.5 Record Layout', 'layout body', '',
  ].join('\n');
  const { md: out, stats } = headingize(md);
  assert.equal(stats.mergedTocLines, 1, 'merged line must be detected');
  assert.equal(stats.byPageTop, 0, `no page-top shell expected, got:\n${out}`);
  assert.ok(!/^#{1,6} .*\.\.\./m.test(out), 'raw TOC-line titles must not leak into headings');
  const p41 = out.indexOf('## 4.1 Overview');
  const p42 = out.indexOf('## 4.2 File Directory and File Name for GXS-EDI User');
  const p421 = out.indexOf('## 4.2.1 File Directory');
  const p422 = out.indexOf('## 4.2.2 File Name');
  const p45 = out.indexOf('## 4.5 Record Layout');
  for (const [name, pos] of [['4.1', p41], ['4.2', p42], ['4.2.1', p421], ['4.2.2', p422], ['4.5', p45]]) {
    assert.ok(pos >= 0, `${name} heading missing:\n${out}`);
  }
  assert.ok(p41 < p42 && p42 < p421 && p421 < p422 && p422 < p45, 'in-place headings must keep body order');
  assert.ok(out.includes('name body'), 'body text after last sub-heading lost');
});

test('headingize TOC regex: over-140 folded TOC line (TOC_ENTRY_RE misses entirely) still splits (S6 round-2, folded 2.2/3.1 lines)', async () => {
  const { headingize } = await import('../lib/headingize.mjs');
  // ~190-char folded line: the 140-char title cap makes TOC_ENTRY_RE fail on the
  // whole line, so the 2.2 family produced NO entries at all. The line-tail
  // dot-leader anchor must recover the segments.
  const longLine = '- 2.2 TRANSFER FILE (VARIABLE LENGTH FORMAT)....5 2.2.1 Presentment....5 '
    + '2.2.2 Retrieval Request / First Escalation / Second Escalation....6 '
    + '2.2.3 Representment....7 2.2.4 Reconciliation Data....7';
  const md = [
    '<a id="pdf-page-1"></a>', 'cover', '',
    '<a id="pdf-page-2"></a>', 'Table of Contents',
    '- 1 Alpha Section Title Here....3',
    '- 3 Another Section Title Here....8',
    '- 4 Fourth Section Title....9',
    longLine, '',
    '<a id="pdf-page-3"></a>', '1 Alpha Section Title Here', 'a body', '',
    '<a id="pdf-page-5"></a>', '2.2 Transfer File (Variable Length Format)', 'intro',
    '2.2.1 Presentment', 'p body', '',
    '<a id="pdf-page-6"></a>', '2.2.2 Retrieval Request / First Escalation / Second Escalation', 'rr body', '',
    '<a id="pdf-page-7"></a>', '2.2.3 Representment', 'rep body',
    '2.2.4 Reconciliation Data', 'rec body', '',
    '<a id="pdf-page-8"></a>', '3 Another Section Title Here', 'three body', '',
    '<a id="pdf-page-9"></a>', '4 Fourth Section Title', 'four body', '',
  ].join('\n');
  const { md: out, stats } = headingize(md);
  assert.ok(stats.mergedTocLines >= 1, 'long folded line must be split');
  assert.equal(stats.byPageTop, 0);
  assert.ok(stats.tocEntries >= 6, `segments expected, got ${stats.tocEntries}`);
  for (const h of [
    '## 2.2 Transfer File (Variable Length Format)',
    '## 2.2.1 Presentment',
    '## 2.2.2 Retrieval Request / First Escalation / Second Escalation',
    '## 2.2.3 Representment',
    '## 2.2.4 Reconciliation Data',
  ]) assert.ok(out.includes(h), `missing heading: ${h}`);
});

test('promote-patterns outrank chrome: opted-in section title survives 3-page top-zone recurrence (2022-08 G-1-02)', async () => {
  const t = 'Market Specific Data with Additional Authorization Data';
  const md = `## ${t}\na\n<a id="pdf-page-2"></a>\n## ${t}\nb\n<a id="pdf-page-3"></a>\n## ${t}\nc\n<a id="pdf-page-4"></a>\n## Other\nx`;
  const r = stripMineruHeadings(md, { promotePatterns: [`^${t}$`] });
  assert.equal((r.text.match(new RegExp(`^# ${t}$`, 'gm')) || []).length, 3);
  assert.equal(r.promoted, 3);
  // without the opt-in, chrome dominance still removes them (behaviour unchanged)
  const r2 = stripMineruHeadings(md, {});
  assert.equal((r2.text.match(new RegExp(`^# ${t}$`, 'gm')) || []).length, 0);
});

test('split-chapters part cut: heading snap and blank-line fallback scan the chunk-local region (arol-ts G-R2-01)', async () => {
  // The part-cut scans index part-local offsets into the ABSOLUTE linesWithPage
  // array. Without the c.firstIdx offset, the heading snap matched heading lines
  // from unrelated earlier regions and cuts landed mid-subsection.
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const pexec = promisify(execFile);
  const os = await import('node:os');
  const dir = await (await import('node:fs/promises')).mkdtemp(path.join(os.tmpdir(), 'split-partsnap-'));
  const mdPath = path.join(dir, 'in.md');
  const outDir = path.join(dir, 'out');
  // preamble region (>max-lines) then one giant chapter; a decoy '# Decoy' heading
  // sits in the preamble at the exact offset the un-offset scan would inspect for
  // the giant chapter's first part cut.
  const lines = ['# Preamble'];
  for (let i = 0; i < 30; i++) lines.push(`preamble line ${i}`);
  lines.push('# Decoy', 'decoy body');
  lines.push('# Giant', 'intro');
  for (let i = 0; i < 30; i++) {
    if (i === 15) lines.push('# Mid Section');
    lines.push(`giant line ${i}`);
  }
  await writeFile(mdPath, lines.join('\n'));
  await pexec('node', [
    path.join(PKG_ROOT, 'lib', 'split-chapters.mjs'),
    '--in', mdPath, '--out', outDir, '--headingize', '--max-lines', '20',
  ], { cwd: REPO_ROOT, timeout: 60000 });
  const giant = (await readFile(path.join(outDir, 'chapters')) .catch(() => null));
  const fs = await import('node:fs/promises');
  const names = (await fs.readdir(path.join(outDir, 'chapters'))).filter((f) => f.endsWith('.md')).sort();
  const giantFile = names.find((f) => f.includes('giant') || f.includes('preamble'));
  // the second part of the giant chapter must start at '# Mid Section' (heading
  // snap), not at a decoy-influenced arbitrary offset
  const mid = names.find((f) => /mid|part/i.test(f));
  let ok = false;
  for (const f of names) {
    const raw = await fs.readFile(path.join(outDir, 'chapters', f), 'utf8');
    const body = raw.startsWith('---\n') ? raw.split('---\n')[2] : raw;
    if (body.startsWith('# Mid Section')) { ok = true; break; }
  }
  assert.ok(ok, `heading snap must open a chapter/part with the real boundary heading; got ${names.join(',')}`);
  void giant; void giantFile; void mid;
});

test('headingize outline anchor: table rows are never anchors and fused title+body lines are not replaced (B-19, an6022)', async () => {
  const { headingize } = await import('../lib/headingize.mjs');
  const md = [
    '<a id="pdf-page-4"></a>',
    'intro',
    '| Topic | (Session A) | (Session B) | System |',
    '| --- | --- | --- | --- |',
    '| Message layouts | √ | √ | √ |',
    '| Message flows | √ |  |  |',
    'Message layouts',
    'body of the section',
    'Subfield 004 (Acceptor Customer Service Phone Number) DE 122, subfield 004 contains the phone number of the acceptor customer service desk.',
    '',
  ].join('\n');
  const outline = [
    { title: 'Message layouts', page: 4, depth: 2 },
    { title: 'Subfield 004 (Acceptor Customer Service Phone Number)', page: 4, depth: 6 },
  ];
  const { md: out, stats } = headingize(md, { outline });
  assert.ok(out.includes('| Message layouts | √ | √ | √ |'), `table data row swallowed:\n${out}`);
  assert.ok(out.includes('| Topic | (Session A) | (Session B) | System |'), 'table header lost');
  assert.ok(out.includes('## Message layouts\n'), 'section heading not placed on the prose line');
  assert.ok(out.includes('contains the phone number of the acceptor customer service desk.'), 'fused line body text lost');
  assert.equal(stats.unmatched, 0);
});
