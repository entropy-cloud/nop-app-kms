// tests/helpers/office-workdir.ts — a minimal S5-done Office workdir written by tests.
// Not a committed binary tree: the query stack reads state.yaml, the chapter sidecars and
// bodies, and the asset manifest; the remaining artifacts are placeholders on purpose.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const OFFICE_TARGET = 'office-sample';
export const OFFICE_SOURCE_FORMAT = 'docx';
export const OFFICE_ASSET_COUNT = 2;

export const OFFICE_CHAPTERS = [
  {
    file: '001-overview.md',
    title: 'Deployment Overview',
    summary: 'The Winget deployment and its token cache.',
    body: 'The Winget deployment uses a token cache. The cache is cleared every hour.',
  },
  {
    file: '002-config.md',
    title: 'Configuration',
    summary: 'Winget cache settings and the token endpoint.',
    body: 'Set winget.cache.ttl to 3600 seconds. The default token endpoint is https://example.test/token.',
  },
] as const;

// The fixed query set: every positive query names the doc, the chapter its evidence comes
// from and a substring the hit's text_snippet must contain. The negative query has no
// Office evidence at all (the corpus is Office-only).
export const OFFICE_QUERIES = [
  {
    q: 'token cache',
    doc: OFFICE_TARGET,
    chapterFile: '001-overview.md',
    substring: 'token cache',
  },
  { q: '3600 seconds', doc: OFFICE_TARGET, chapterFile: '002-config.md', substring: '3600' },
  {
    q: 'token endpoint',
    doc: OFFICE_TARGET,
    chapterFile: '002-config.md',
    substring: 'https://example.test/token',
  },
] as const;

export const OFFICE_NEGATIVE_QUERY = 'kubernetes operator';

function chapterSidecar(seq: number, chapter: (typeof OFFICE_CHAPTERS)[number]): string {
  return [
    `seq: ${seq}`,
    `file: ${chapter.file}`,
    `title: ${chapter.title}`,
    `summary: ${chapter.summary}`,
    'keywords: []',
    // a page-less source: the query stack must carry null pages, never invent page anchors
    'source: { pages: null }',
  ].join('\n');
}

/** Write `<root>/analyzed/office-sample` and return the document directory. */
export function writeOfficeWorkdir(root: string): string {
  const docDir = path.join(root, 'analyzed', OFFICE_TARGET);
  const chapterDir = path.join(docDir, 'split', 'chapters');
  mkdirSync(chapterDir, { recursive: true });

  writeFileSync(
    path.join(docDir, 'state.yaml'),
    [
      'pipeline: analyzed-pipeline-v1',
      `target: ${OFFICE_TARGET}`,
      `source-format: ${OFFICE_SOURCE_FORMAT}`,
      'stages:',
      '  S5-fidelity-review:',
      '    status: done',
    ].join('\n'),
  );

  OFFICE_CHAPTERS.forEach((chapter, i) => {
    writeFileSync(path.join(chapterDir, chapter.file), chapter.body);
    writeFileSync(
      path.join(chapterDir, chapter.file.replace(/\.md$/, '.yaml')),
      chapterSidecar(i + 1, chapter),
    );
  });

  mkdirSync(path.join(docDir, 'assets'), { recursive: true });
  writeFileSync(
    path.join(docDir, 'assets', 'manifest.yaml'),
    ['assets:', '  - name: media/a.png', '  - name: media/b.png'].join('\n'),
  );

  // placeholders: the query stack never reads these
  mkdirSync(path.join(docDir, 'conversion'), { recursive: true });
  writeFileSync(path.join(docDir, 'conversion', 'full.md'), '# Office Sample\n');
  writeFileSync(path.join(docDir, 'outline.yaml'), 'entries: []\n');
  writeFileSync(path.join(docDir, 'document.yaml'), `target: ${OFFICE_TARGET}\n`);
  writeFileSync(path.join(docDir, 'summary.md'), '# Office Sample\n');

  return docDir;
}
