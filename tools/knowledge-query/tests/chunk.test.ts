// tests/chunk.test.ts — chapter chunking: parent chunks = chapters, oversized chapters
// sub-chunk with inherited meta, image-text extraction from inline details blocks.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { splitLongText, extractImageTextBody, chunkDoc, loadChapters } from '../src/chunk.ts';

void test('splitLongText: short text passes through as a single parent chunk', () => {
  assert.deepEqual(splitLongText('short body', 6000, 0.1), ['short body']);
});

void test('splitLongText: oversized chapter splits by blank-line separator under the cap', () => {
  const paras = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${'x'.repeat(200)}`).join(
    '\n\n',
  );
  const pieces = splitLongText(paras, 2000, 0.1);
  assert.ok(pieces.length > 1, 'produces sub-chunks');
  for (const p of pieces) assert.ok(p.length <= 2000, `piece within cap, got ${p.length}`);
  const rejoined = pieces.join(' @@ ');
  for (const probe of ['Paragraph 0 ', 'Paragraph 39 '])
    assert.ok(rejoined.includes(probe.trim()), `keeps ${probe}`);
});

void test('splitLongText: leaf hard-split applies the 10% overlap', () => {
  const text = 'y'.repeat(5000); // no separators at all
  const pieces = splitLongText(text, 1000, 0.1);
  assert.ok(pieces.length >= 5);
  for (const p of pieces) assert.ok(p.length <= 1000);
  // overlap: piece[i+1] starts inside piece[i]
  assert.ok(pieces[1].length > 0);
  const step = 1000 - 100;
  assert.equal(pieces.length, Math.ceil((5000 - 1000) / step) + 1);
});

void test('extractImageTextBody: html-table conversion body precedes the details anchor', () => {
  const body = [
    'intro paragraph before the image',
    '',
    '<table>',
    '  <tr><td>cell A</td></tr>',
    '</table>',
    '',
    '<details><summary>source image</summary>',
    '',
    '![](images/assets/img-003.png)',
    '',
    '</details>',
    '',
    'following text',
  ].join('\n');
  assert.equal(
    extractImageTextBody(body, 'images/assets/img-003.png'),
    '<table>\n  <tr><td>cell A</td></tr>\n</table>',
  );
});

void test('extractImageTextBody: mermaid fence body and non-converted refs', () => {
  const body = [
    '```flow',
    'graph LR',
    '  A[Auth] --> B[Resp]',
    '```',
    '',
    '<details><summary>source image</summary>',
    '',
    '![](images/assets/img-006.png)',
    '',
    '</details>',
  ].join('\n');
  assert.equal(
    extractImageTextBody(body, 'images/assets/img-006.png'),
    '```flow\ngraph LR\n  A[Auth] --> B[Resp]\n```',
  );
  assert.equal(
    extractImageTextBody(body, 'images/assets/img-999.png'),
    '',
    'unrelated ref finds nothing',
  );
});

void test('chunkDoc: parents = chapters, oversized sub-chunks inherit meta, image-text links back', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-chunk-'));
  try {
    const ch = path.join(dir, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(path.join(ch, '001-intro.md'), 'small intro body');
    writeFileSync(
      path.join(ch, '001-intro.yaml'),
      [
        'seq: 1',
        'file: 001-intro.md',
        'title: Introduction',
        'summary: intro summary',
        'keywords: [intro, basics]',
        'source: { pages: [1, 2] }',
        'images: []',
      ].join('\n'),
    );
    const bigBody = Array.from({ length: 30 }, (_, i) => `Part ${i} ${'z'.repeat(300)}`).join(
      '\n\n',
    );
    writeFileSync(path.join(ch, '002-big.md'), bigBody);
    writeFileSync(
      path.join(ch, '002-big.yaml'),
      [
        'seq: 2',
        'file: 002-big.md',
        'title: Big Chapter',
        'summary: big summary',
        'keywords: [big]',
        'source: { pages: [3, 9] }',
        'images:',
        '  - ref: images/assets/img-002.png',
        '    classification: table',
        '    action: converted',
        '    converted: { kind: html-table, target: images/assets/img-002.png }',
      ].join('\n'),
    );
    writeFileSync(
      path.join(ch, '002-big.md'),
      bigBody +
        '\n\n<table><tr><td>converted cell</td></tr></table>\n\n<details><summary>source image</summary>\n\n![](images/assets/img-002.png)\n\n</details>\n',
    );
    const imgDir = path.join(dir, 'images');
    mkdirSync(imgDir, { recursive: true });
    writeFileSync(
      path.join(imgDir, 'image-registry.yaml'),
      [
        'doc: org/doc',
        'images:',
        '  - { seq: 2, file: locator, page: 2, asset-ref: images/assets/img-002.png, action: converted }',
      ].join('\n'),
    );

    const { target, docClass, chunks } = await chunkDoc(dir, { target: 'org/doc', docClass: 'C' });
    assert.equal(target, 'org/doc');
    assert.equal(docClass, 'C');
    const intro = chunks.filter((c) => c.chapterFile === '001-intro.md');
    assert.equal(intro.length, 1, 'small chapter = 1 parent chunk');
    assert.equal(intro[0].kind, 'text');
    assert.equal(intro[0].ord, 0);
    assert.deepEqual(intro[0].pages, [1, 2]);
    assert.deepEqual(intro[0].keywords, ['intro', 'basics']);

    const big = chunks.filter((c) => c.chapterFile === '002-big.md');
    const bigText = big.filter((c) => c.kind === 'text');
    assert.ok(bigText.length > 1, 'oversized chapter produces sub-chunks');
    for (const c of bigText) {
      assert.equal(c.title, 'Big Chapter');
      assert.deepEqual(c.breadcrumb, ['Big Chapter']);
      assert.deepEqual(c.pages, [3, 9], 'pages inherited');
    }
    const img = big.find((c) => c.kind === 'image-text');
    assert.ok(img, 'image-text sub-chunk exists');
    assert.equal(img.ord, 2, 'ord = registry image seq');
    assert.equal(img.imageRef, 'images/assets/img-002.png');
    assert.ok(img.text.includes('<table>'), 'converted body extracted');
    assert.deepEqual(img.pages, [2], 'image page from registry');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('chunkDoc: registry page map feeds image-text pages; missing registry falls back', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-chunk2-'));
  try {
    const ch = path.join(dir, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    const body =
      '<div>converted form</div>\n\n<details><summary>source image</summary>\n\n![](images/assets/img-005.png)\n\n</details>\n';
    writeFileSync(path.join(ch, '001-form.md'), body);
    writeFileSync(
      path.join(ch, '001-form.yaml'),
      [
        'seq: 1',
        'file: 001-form.md',
        'title: Form',
        'summary: form summary',
        'keywords: []',
        'source: { pages: [7, 8] }',
        'images:',
        '  - { ref: images/assets/img-005.png, classification: form, action: converted, converted: { kind: html-table, target: x } }',
      ].join('\n'),
    );
    // no image-registry.yaml -> page falls back to chapter pages[0]
    const { chunks } = await chunkDoc(dir, { target: 'o/d' } as any);
    const img = chunks.find((c) => c.kind === 'image-text');
    assert.deepEqual(img!.pages, [7]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('loadChapters: unreadable sidecar or missing body skips without failing', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-chunk3-'));
  try {
    const ch = path.join(dir, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(path.join(ch, '001-bad.yaml'), 'seq: [unclosed\n');
    writeFileSync(path.join(ch, '002-orphan.yaml'), 'seq: 2\nfile: 002-orphan.md\ntitle: Orphan\n');
    const chapters = await loadChapters(dir);
    assert.equal(chapters.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('loadChapters reports skipped chapters instead of dropping them silently (audit B-04)', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-chunk-skip-'));
  try {
    const ch = path.join(dir, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(path.join(ch, '001-good.md'), 'A healthy chapter body about sync windows.');
    writeFileSync(
      path.join(ch, '001-good.yaml'),
      'seq: 1\nfile: 001-good.md\ntitle: Good\nsummary: s\nkeywords: []\nsource: { pages: [1] }\n',
    );
    writeFileSync(path.join(ch, '002-broken.yaml'), 'foo: [unclosed\n');
    writeFileSync(
      path.join(ch, '003-orphan.yaml'),
      'seq: 3\nfile: 003-missing.md\ntitle: Orphan\nsummary: s\nkeywords: []\nsource: { pages: [3] }\n',
    );
    const skips: Array<{ file: string; reason: string }> = [];
    const chapters = await loadChapters(dir, (s) => skips.push(s));
    assert.equal(chapters.length, 1, 'the healthy chapter still loads');
    assert.equal(chapters[0].file, '001-good.md');
    assert.equal(skips.length, 2, 'both skips reported');
    assert.ok(
      skips.some((s) => s.file === '002-broken.yaml' && /unreadable sidecar/.test(s.reason)),
    );
    assert.ok(skips.some((s) => s.file === '003-missing.md' && /missing/.test(s.reason)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('chunkDoc attaches sub-section heading to breadcrumb for rerank metadata', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-chunk-heading-'));
  try {
    const chDir = path.join(dir, 'split', 'chapters');
    mkdirSync(chDir, { recursive: true });
    writeFileSync(path.join(dir, 'state.yaml'), 'pipeline: analyzed-pipeline-v1\n');
    writeFileSync(
      path.join(chDir, '001-doc.md'),
      '# Chapter 6. Reference format\n\nintro\n\n## Level indicators or level-numbers (01 and 77)\n\ndefinition body\n',
    );
    writeFileSync(
      path.join(chDir, '001-doc.yaml'),
      'title: "Chapter 6. Reference format"\nfile: 001-doc.md\nsource: { pages: [81, 84] }\nkeywords: []\nimages: []\n',
    );
    const { chunks } = await chunkDoc(dir, { target: 'org/doc', docClass: 'D' });
    const section = chunks.find((c) => c.kind === 'text' && c.text.includes('definition body'));
    assert.ok(section);
    assert.deepEqual(section.breadcrumb, [
      'Chapter 6. Reference format',
      'Level indicators or level-numbers (01 and 77)',
    ]);
    assert.equal(section.ord, 1, 'ord continues across markdown sections');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('splitLongText prefers sentence boundaries over character cuts', () => {
  const sentences = Array.from(
    { length: 24 },
    (_, i) => `Sentence ${i} explains the COBOL rule number ${i}.`,
  ).join(' ');
  const pieces = splitLongText(sentences, 320, 0.1);
  assert.ok(pieces.length > 1);
  for (const p of pieces.slice(0, -1)) {
    assert.match(p, /\.\s*$/, `piece must end on a sentence: ...${p.slice(-40)}`);
  }
  assert.equal(pieces.join(''), sentences, 'no character is lost or duplicated');
});
