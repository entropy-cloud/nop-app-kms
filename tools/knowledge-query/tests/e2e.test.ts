// tests/e2e.test.ts — end-to-end on a synthetic corpus fixture (5a): build a tiny
// analyzed/ tree spanning several orgs and shapes (4-segment org-a target, Chinese-content
// chapter, oversized chapter, image-text chapter, class-D dictionary), index it, and
// assert retrieval behavior across the whole stack (walk -> chunk -> store -> search).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { openStore } from '../src/store.ts';
import { search } from '../src/search.ts';
import { loadConfig } from '../src/config.ts';

function chapter(
  dir: string,
  name: string,
  {
    title,
    summary,
    keywords = [],
    pages = [1],
    body = '',
    images = [],
  }: {
    title: string;
    summary: string;
    keywords?: string[];
    pages?: number[];
    body?: string;
    images?: any[];
  },
) {
  writeFileSync(path.join(dir, `${name}.md`), body);
  writeFileSync(
    path.join(dir, `${name}.yaml`),
    [
      'seq: 1',
      `file: ${name}.md`,
      `title: ${title}`,
      `summary: ${summary}`,
      `keywords: [${keywords.join(', ')}]`,
      `source: { pages: [${pages.join(', ')}] }`,
      `images: [${images.map((i) => `{ ref: ${i.ref}, action: ${i.action}, converted: { kind: html-table, target: x } }`).join(', ')}]`,
    ].join('\n'),
  );
}

function doc(root: string, target: string, docClass: string, chapters: any[]) {
  const dir = path.join(root, ...target.split('/'));
  const ch = path.join(dir, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(dir, 'state.yaml'),
    `pipeline: analyzed-pipeline-v1\ntarget: ${target}\nstages:\n  S5-fidelity-review:\n    status: done\n`,
  );
  writeFileSync(path.join(dir, 'classify.yaml'), `doc-class: ${docClass}\n`);
  chapters.forEach((c: any, i: number) => {
    chapter(ch, String(i + 1).padStart(3, '0') + '-' + c.name, c);
  });
}

async function buildFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-e2e-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const bigBody = Array.from(
    { length: 140 },
    (_, i) => `Paragraph ${i}: sync schedule tier ${i} rates apply to cross-border volume.`,
  ).join('\n\n');
  doc(root, 'org-a/specs/sub/Token-Guide', 'B', [
    {
      name: 'intro',
      title: 'Specs Introduction',
      summary: 'org-a token service overview',
      keywords: ['specs', 'token'],
      body: 'Org-A Token Service provisions access tokens.',
    },
    {
      name: 'big',
      title: 'Big Fee Chapter',
      summary: 'long fee schedule',
      keywords: ['fee', 'schedule'],
      pages: [10, 30],
      body: bigBody,
    },
  ]);
  doc(root, 'initech/tech-spec/cn-spec', 'C', [
    {
      name: 'chinese',
      title: '中国费率说明',
      summary: 'initech fee rates in Chinese',
      keywords: ['费率'],
      body: 'A卡跨行同步窗口费率表：A类卡 0.35%，B类卡 0.45%。',
    },
  ]);
  doc(root, 'org-b/dict/codes', 'D', [
    {
      name: 'codes',
      title: 'Response Codes',
      summary: 'decline code dictionary',
      keywords: ['codes'],
      body: 'Response code 05 means Do Not Honor.',
    },
    {
      name: 'img',
      title: 'Escalation Image',
      summary: 'escalation table as image',
      keywords: ['escalation'],
      pages: [7],
      body: '<table><tr><td>escalation reason 13</td></tr></table>\n\n<details><summary>source image</summary>\n\n![](images/assets/img-003.png)\n\n</details>\n',
      images: [{ ref: 'images/assets/img-003.png', action: 'converted' }],
    },
  ]);
  // half-built doc: outline only, must be skipped
  const half = path.join(root, 'orgx', 'half');
  mkdirSync(half, { recursive: true });
  writeFileSync(path.join(half, 'outline.yaml'), 'entries: []\n');

  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  return { root, cfgPath };
}

void test('e2e: Chinese query retrieves Chinese-content chapter via trigram', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const config = await loadConfig({ userConfig: cfgPath });
  const store = openStore(path.join(root, 'index-data', 'kb.sqlite'), { tokenizer: 'trigram' });
  const r = await search(store, null, config, {
    q: '同步窗口费率表',
    filter: { field: 'org', operator: '=', value: 'initech' },
  });
  assert.ok(r.results.length >= 1, 'CJK substring match finds the chapter');
  assert.equal(r.results[0].doc, 'initech/tech-spec/cn-spec');
  assert.ok(r.results[0].text_snippet.includes('同步窗口'), 'hit sentence is the Chinese one');
  store.close();
});

void test('e2e: oversized chapter produced sub-chunks; provenance stays complete', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const config = await loadConfig({ userConfig: cfgPath });
  const store = openStore(path.join(root, 'index-data', 'kb.sqlite'), { tokenizer: 'trigram' });
  const r = await search(store, null, config, {
    q: 'sync schedule',
    filter: { field: 'system', operator: '=', value: 'specs' },
    debug: true,
  });
  assert.ok(r.results.length >= 2, 'multiple sub-chunks of the big chapter hit');
  for (const hit of r.results) {
    assert.equal(hit.doc, 'org-a/specs/sub/Token-Guide');
    assert.ok(hit.source.text_hash && hit.source.pages.length && hit.source.chapter_file);
  }
  store.close();
});

void test('e2e: image-text sub-chunk is retrievable and filterable by kind', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const config = await loadConfig({ userConfig: cfgPath });
  const store = openStore(path.join(root, 'index-data', 'kb.sqlite'), { tokenizer: 'trigram' });
  const r = await search(store, null, config, {
    q: 'escalation reason',
    filter: { field: 'kind', operator: '=', value: 'image-text' },
  });
  assert.ok(r.results.length >= 1);
  assert.equal(r.results[0].kind, 'image-text');
  assert.ok(r.results[0].text_snippet.includes('escalation'), 'textified body is searchable');
  store.close();
});

void test('e2e: class-D filter isolates the dictionary doc; half-built corpus doc never indexed', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const config = await loadConfig({ userConfig: cfgPath });
  const store = openStore(path.join(root, 'index-data', 'kb.sqlite'), { tokenizer: 'trigram' });
  const r = await search(store, null, config, {
    q: 'response code honor',
    filter: { field: 'class', operator: '=', value: 'D' },
  });
  assert.ok(r.results.length >= 1);
  assert.equal(r.results[0].doc, 'org-b/dict/codes');
  assert.equal(store.getDoc('orgx/half'), null, 'half-built doc gated out');
  store.close();
});
