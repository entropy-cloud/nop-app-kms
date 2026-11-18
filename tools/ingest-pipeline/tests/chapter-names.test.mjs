// tests/chapter-names.test.mjs — 章节英文命名（docs/architecture/chapter-naming-design.md）
// 覆盖：共享核的 slug 政策/缓存键/改名计划/index 重写/token 替换，以及 S3 命名模块的
// 分批调用、复用、降级与留痕。全部离线（假 provider）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { readYamlFile } from '../src/config.mjs';
import {
  kebabAscii, asciiFallbackSlug, isValidSlug, isValidNameEn, truncateSlug,
  entryReusable, uniqueSlugs, validateNames, parseNamesYaml, serializeNames,
  planRenames, rewriteIndexMd, rewriteRefText, replaceToken, orderSidecar,
  chapterTitleOf, chapterSeqOf,
} from '../lib/chapter-names.mjs';
import { collectChapters, planNaming, needsNaming, nameBatches, ensureChapterNames } from '../src/core/naming.mjs';

test('slug 政策：ASCII/长度/形状，英文名派生确定性', () => {
  assert.equal(kebabAscii('Domestic Fee Table'), 'domestic-fee-table');
  assert.equal(kebabAscii("Stand-in Processing (part 5)"), 'stand-in-processing-part-5');
  assert.equal(kebabAscii('0800 Network Management'), '0800-network-management');
  assert.equal(kebabAscii('namer’s fee list'), 'namers-fee-list');
  assert.ok(isValidSlug(kebabAscii('A'.repeat(80))));
  assert.ok(truncateSlug(kebabAscii('Fee Schedule For Domestic Merchant Acquiring Transactions 2026')).length <= 48);
  assert.equal(truncateSlug('a'.repeat(60)).length, 48);
  assert.equal(truncateSlug('short'), 'short');
});

test('slug 政策拒绝非 ASCII；英文名必须有 ASCII 字母且无 CJK', () => {
  assert.equal(isValidSlug('授权转接系统'), false);
  assert.equal(isValidSlug('-leading-dash'), false);
  assert.equal(isValidSlug('double--dash'), false);
  assert.equal(isValidSlug('a'.repeat(49)), false);
  assert.equal(isValidNameEn('授權轉接系統'), false);
  assert.equal(isValidNameEn('0800'), false, 'digits only is not a name');
  assert.equal(isValidNameEn('Token C5 signature batch exchange (part 5)'), true);
  assert.equal(isValidNameEn('a'.repeat(65)), false);
});

test('无 AI 兜底：只取 ASCII 词根，全中文退到 chapter-<seq>', () => {
  assert.equal(asciiFallbackSlug('授權轉接系統連線架構簡介', 7), 'chapter-7');
  assert.equal(asciiFallbackSlug('1. 國內卡在國內消費 incoming', 3), 'incoming');
  assert.equal(asciiFallbackSlug('0800 交易訊息流程', 15), '0800');
  assert.ok(isValidSlug(asciiFallbackSlug('交易訊息流程', 15)));
});

test('唯一化：同名英文名加 -2/-3 后缀', () => {
  const entries = uniqueSlugs([
    { seq: 1, title: 'a', 'name-en': 'Fee Table' },
    { seq: 2, title: 'b', 'name-en': 'Fee Table' },
    { seq: 3, title: 'c', 'name-en': 'Fee Table' },
  ]);
  assert.deepEqual(entries.map((e) => e.slug), ['fee-table', 'fee-table-2', 'fee-table-3']);
});

test('缓存键 = seq + 源标题逐字（标题变了即失效）', () => {
  const e = { seq: 3, title: '授權轉接系統', 'name-en': 'Switching system', slug: 'switching-system' };
  assert.equal(entryReusable(e, 3, '授權轉接系統'), true);
  assert.equal(entryReusable(e, 4, '授權轉接系統'), false, 'seq drift invalidates');
  assert.equal(entryReusable(e, 3, '授權轉接系統（修訂）'), false, 'title change invalidates');
  assert.equal(entryReusable({ ...e, slug: '授權' }, 3, '授權轉接系統'), false, 'invalid slug invalidates');
});

test('命名表 YAML 往返 + 非法条目被丢弃', () => {
  const doc = {
    version: 1, status: 'complete', 'generated-at': 'x', model: 'm', prompt: 'p',
    glossary: [{ zh: '授權轉接系統', en: 'Authorization Switching System' }],
    entries: [{ seq: 1, title: '封面', 'name-en': 'Cover', slug: 'cover', source: 'ai' }, { seq: 0, title: 'x' }],
  };
  const back = parseNamesYaml(serializeNames(doc));
  assert.equal(back.entries.length, 1);
  assert.equal(back.entries[0]['name-en'], 'Cover');
  assert.equal(back.glossary.length, 1);
  assert.equal(back.status, 'complete');
});

test('validateNames：覆盖、同源、缺项都能被抓出来', () => {
  const chapters = [{ seq: 1, file: '001-a.md', title: '甲' }, { seq: 2, file: '002-b.md', title: '乙' }];
  const good = uniqueSlugs([
    { seq: 1, title: '甲', 'name-en': 'Alpha' },
    { seq: 2, title: '乙', 'name-en': 'Beta' },
  ]);
  assert.equal(validateNames(good, chapters).ok, true);
  const missing = validateNames([good[0]], chapters);
  assert.equal(missing.ok, false);
  assert.equal(missing.issues[0].code, 'N-MISSING');
  const skewed = [{ seq: 1, title: '甲', 'name-en': 'Alpha', slug: 'zzz' }, good[1]];
  assert.ok(validateNames(skewed, chapters).issues.some((i) => i.code === 'N-DERIVE'));
  const dedupeOk = validateNames([{ seq: 1, title: '甲', 'name-en': 'Alpha', slug: 'alpha-2' }, good[1]], chapters);
  assert.equal(dedupeOk.ok, true, 'dedupe suffix counts as derived');
});

test('planRenames：md 与 sidecar 成对，序号不变', () => {
  const chapters = [{ seq: 7, file: '007-授权.md', title: '授權' }];
  const entries = uniqueSlugs([{ seq: 7, title: '授權', 'name-en': 'Authorization' }]);
  const plans = planRenames(chapters, entries);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].fromMd, '007-授权.md');
  assert.equal(plans[0].toMd, '007-authorization.md');
  assert.equal(plans[0].fromSide, '007-授权.yaml');
  assert.equal(plans[0].toSide, '007-authorization.yaml');
  assert.equal(planRenames([{ seq: 7, file: '007-authorization.md', title: '授權' }], entries).length, 0, 'idempotent');
});

test('rewriteIndexMd：5 列 → 6 列并改链接，重复执行不漂移', () => {
  const before = [
    '# Chapter Index — full.md',
    '',
    '- chapters: 2',
    '',
    '| 章节 | 文件 | 页码范围（PDF） | 行数 | sha256（前 12） |',
    '| --- | --- | --- | --- | --- |',
    '| [授權轉接系統](chapters/001-授权转接系统.md) | 001-授权转接系统.md | pdf-page-1–2 | 10 | aaaaaaaaaaaa |',
    '| [Introduction](chapters/002-introduction.md) | 002-introduction.md | pdf-page-3–4 | 5 | bbbbbbbbbbbb |',
    '',
  ].join('\n');
  const plans = planRenames(
    [{ seq: 1, file: '001-授权转接系统.md', title: '授權轉接系統' }],
    uniqueSlugs([{ seq: 1, title: '授權轉接系統', 'name-en': 'Authorization switching system' }]),
  );
  const after = rewriteIndexMd(before, plans);
  assert.match(after, /\| 章节 \| 英文名（AI 审定） \| 文件 \| 页码范围（PDF） \| 行数 \| sha256（前 12） \|/);
  assert.match(after, /\[授權轉接系統\]\(chapters\/001-authorization-switching-system\.md\) \| Authorization switching system \| 001-authorization-switching-system\.md \| pdf-page-1–2 \| 10 \| aaaaaaaaaaaa \|/);
  assert.match(after, /\| \[Introduction\]\(chapters\/002-introduction\.md\) \| - \| 002-introduction\.md \|/);
  assert.equal(rewriteIndexMd(after, plans), after, 'idempotent');
  assert.ok(before.startsWith('# Chapter Index'), 'header lines preserved');
});

test('replaceToken 不误伤前缀相同的文件名', () => {
  assert.equal(replaceToken('a 015-foo.md b 015-foo-bar.md', '015-foo.md', '015-bar.md'), 'a 015-bar.md b 015-foo-bar.md');
  assert.equal(rewriteRefText('file: split/chapters/009-x.md', [{ fromMd: '009-x.md', toMd: '009-y.md', fromSide: '009-x.yaml', toSide: '009-y.yaml' }]),
    'file: split/chapters/009-y.md');
});

test('sidecar 字段顺序：file → name-en → slug → source', () => {
  const out = orderSidecar({ summary: null, source: { pages: [1, 2] }, file: '001-a.md', 'name-en': 'A', seq: 1, title: 'T', slug: 'a' });
  assert.deepEqual(Object.keys(out), ['seq', 'file', 'title', 'name-en', 'slug', 'source', 'summary']);
});

test('chapterTitleOf / chapterSeqOf', () => {
  const md = '---\ntitle: "紅利扣抵交易之Token C5 (part 5)"\n---\nbody';
  assert.equal(chapterTitleOf(md, '112-x.md'), '紅利扣抵交易之Token C5 (part 5)');
  assert.equal(chapterTitleOf('# Heading here\nbody', '002-y.md'), 'Heading here');
  assert.equal(chapterTitleOf('body only', '003-中文.md'), '中文');
  assert.equal(chapterSeqOf('112-x.md'), 112);
  assert.ok(Number.isNaN(chapterSeqOf('no-seq.md')));
});

test('needsNaming：nonascii 只命中非 ASCII 标题，all 全命中', () => {
  const chapters = [{ seq: 1, file: '001-intro.md', title: 'Introduction' }, { seq: 2, file: '002-授權.md', title: '授權轉接' }];
  assert.equal(needsNaming(chapters, 'nonascii'), true);
  assert.equal(needsNaming(chapters, 'all'), true);
  assert.equal(needsNaming([chapters[0]], 'nonascii'), false);
  assert.equal(needsNaming([], 'all'), false);
});

test('planNaming：命中复用，其余待命名', () => {
  const chapters = [{ seq: 1, file: '001-a.md', title: '甲' }, { seq: 2, file: '002-b.md', title: '乙' }];
  const existing = parseNamesYaml(serializeNames({
    entries: [{ seq: 1, title: '甲', 'name-en': 'Alpha', slug: 'alpha', source: 'ai' }],
  }));
  const { reuse, pending } = planNaming(chapters, existing);
  assert.equal(reuse.length, 1);
  assert.deepEqual(pending.map((c) => c.seq), [2]);
});

// ---- S3 命名模块（假 provider）------------------------------------------------

async function seedSplit(outDir, chapters) {
  const dir = path.join(outDir, 'split', 'chapters');
  await mkdir(dir, { recursive: true });
  for (const c of chapters) {
    await writeFile(path.join(dir, c.file), `---\ntitle: "${c.title}"\nsource: full.md\npages: 1-2\nsha256: abc123abc123\n---\nbody of ${c.file}\n`, 'utf8');
  }
  return path.join(outDir, 'split');
}

test('nameBatches：分批 + 只重试缺失项 + 非法名降级为 ASCII 兜底', async () => {
  const calls = [];
  const ctx = await makeCtx({
    providers: fakeProviders({
      replies: {
        namer: (call) => {
          calls.push(call.userData);
          const seqs = [...call.userData.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
          // 只剩 seq 1 的重试：仍然给出非法名（无字母）
          if (seqs.length === 1) return 'names:\n  - seq: 1\n    name-en: ""\n';
          return `names:\n${seqs.filter((s) => s !== 1).map((s) => `  - seq: ${s}\n    name-en: Chapter ${s}`).join('\n')}`;
        },
      },
    }),
  });
  const pending = [
    { seq: 1, file: '001-a.md', title: '甲' },
    { seq: 2, file: '002-b.md', title: '乙' },
    { seq: 3, file: '003-c.md', title: '丙' },
  ];
  const { entries, fallbackSeqs } = await nameBatches(ctx, pending, [{ zh: '甲', en: 'Alpha' }], { batchSize: 3, maxRetries: 1 });
  assert.equal(entries.length, 3);
  assert.equal(calls.length, 2, 'first attempt + one retry of only the invalid/missing seqs');
  assert.match(calls[1], /^1\. 甲/m, 'retry carries only the missing seqs');
  assert.deepEqual(fallbackSeqs, [1], 'seq 1 stayed invalid after retry -> fallback');
  const bySeq = new Map(entries.map((e) => [e.seq, e]));
  assert.equal(bySeq.get(2)['name-en'], 'Chapter 2');
  assert.equal(bySeq.get(3)['name-en'], 'Chapter 3');
  assert.equal(bySeq.get(1).source, 'fallback');
  assert.equal(bySeq.get(1)['name-en'], 'chapter-1', 'fallback stays ASCII');
});

test('ensureChapterNames：写命名表 + decisions 留痕 + workitem（降级可见）', async () => {
  const ctx = await makeCtx({
    providers: fakeProviders({
      replies: {
        namer: (call) => (call.userData.includes('Total chapters:')
          ? 'glossary:\n  - zh: 授權轉接系統\n    en: Authorization Switching System\n'
          : 'names:\n  - seq: 1\n    name-en: Authorization switching system\n  - seq: 2\n    name-en: 授權\n'), // seq2 CJK -> invalid
      },
    }),
    config: { models: { classifier: {} }, images: {}, pipeline: { split: {}, naming: { batchSize: 10, maxRetries: 0 } } },
  });
  const splitDir = await seedSplit(ctx.outDir, [
    { seq: 1, file: '001-授权.md', title: '授權轉接系統連線架構簡介' },
    { seq: 2, file: '002-授權.md', title: '服務簡述' },
  ]);
  const doc = await ensureChapterNames(ctx, splitDir);
  assert.equal(doc.status, 'partial', 'a fallback entry makes the table partial');
  const names = await readYamlFile(path.join(ctx.outDir, 'chapter-names.yaml'));
  assert.equal(names.entries.length, 2);
  assert.equal(names.entries[0].slug, 'authorization-switching-system');
  assert.equal(names.glossary.length, 1);
  const decisions = await readdir(path.join(ctx.outDir, 'decisions'));
  assert.ok(decisions.includes('S3-chapter-names.yaml'));
  const workitems = await readdir(path.join(ctx.outDir, 'workitems'));
  assert.ok(workitems.includes('S3-naming-gap.yaml'), 'fallback is visible as a workitem');
  const wi = await readYamlFile(path.join(ctx.outDir, 'workitems', 'S3-naming-gap.yaml'));
  assert.deepEqual(wi.detail.seqs, [2]);
});

test('ensureChapterNames：全 ASCII 文档不调 AI；已有命名表直接复用', async () => {
  let called = 0;
  const ctx = await makeCtx({
    providers: fakeProviders({ replies: { namer: () => { called++; return 'names: []'; } } }),
    config: { models: { classifier: {} }, images: {}, pipeline: { split: {}, naming: {} } },
  });
  const splitDir = await seedSplit(ctx.outDir, [{ seq: 1, file: '001-introduction.md', title: 'Introduction' }]);
  assert.equal(await ensureChapterNames(ctx, splitDir), null);
  assert.equal(called, 0, 'no LLM call for ASCII-only titles');

  await writeFile(path.join(ctx.outDir, 'chapter-names.yaml'), [
    'version: 1',
    'status: complete',
    'entries:',
    '  - seq: 1',
    '    title: Introduction',
    '    name-en: Introduction',
    '    slug: introduction',
    '    source: ai',
    '',
  ].join('\n'), 'utf8');
  const again = await ensureChapterNames(ctx, splitDir);
  assert.equal(again.entries.length, 1);
  assert.equal(called, 0, 'reused without any call');
});

test('collectChapters 从真实磁盘读 seq/title', async () => {
  const ctx = await makeCtx({});
  const splitDir = await seedSplit(ctx.outDir, [
    { seq: 1, file: '001-授权.md', title: '甲' },
    { seq: 2, file: '002-beta.md', title: 'Beta' },
  ]);
  const chapters = await collectChapters(splitDir);
  assert.deepEqual(chapters.map((c) => c.seq), [1, 2]);
  assert.deepEqual(chapters.map((c) => c.title), ['甲', 'Beta']);
  assert.deepEqual(chapters.map((c) => c.file), ['001-授权.md', '002-beta.md']);
  const text = await readFile(path.join(splitDir, 'chapters', '001-授权.md'), 'utf8');
  assert.match(text, /body of/);
});