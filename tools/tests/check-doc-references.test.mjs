#!/usr/bin/env node
// check-doc-references.test.mjs — guard coverage for timeliness explicit links and
// normative template placeholders (node --test).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkReferences, findPlaceholder } from '../check-doc-references.mjs';

function fixture(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-docref-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const names = [];
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
    names.push(name);
  }
  return { root, names };
}

test('injected normative placeholders fail the guard', async (t) => {
  assert.match(findPlaceholder('- <capability>'), /template-list-placeholder/);
  assert.match(findPlaceholder('| Add page/screen | <path> | <command> | <YYYY-MM-DD> |'), /template-cell-placeholder/);
  assert.match(findPlaceholder('- Product summary:'), /unfilled-template-field/);
  const { root, names } = fixture(t, {
    'docs/requirements/product-scope.md': '# Product Scope\n\n- Product summary:\n- <capability>\n\n| Add page/screen | <path> | <command> | <YYYY-MM-DD> |\n',
  });
  const result = await checkReferences(root, { files: names });
  assert.equal(result.failures.length, 3);
  assert.ok(result.failures.every((f) => f.includes('[placeholder]')));
});

test('injected timeliness explicit broken links fail the guard', async (t) => {
  const { root, names } = fixture(t, {
    'docs/logs/2026/12-25.md': '# Log\n\n- [missing note](2026-11-17-0230-missing.md)\n',
    'docs/roadmaps/README.md': '# Roadmaps\n\n| [absent-roadmap.md](absent-roadmap.md) | scope |\n',
  });
  const result = await checkReferences(root, { files: names });
  assert.equal(result.failures.length, 2);
  assert.ok(result.failures.some((f) => f.includes('docs/logs/2026/12-25.md') && f.includes('[link]')));
  assert.ok(result.failures.some((f) => f.includes('docs/roadmaps/README.md') && f.includes('[link]')));
});

test('legitimate CLI metasyntax, example fences and annotations pass', async (t) => {
  const { root, names } = fixture(t, {
    'docs/context/project-context.md': [
      '# Project Context',
      '',
      'Run `node tools/ingest-pipeline/cli.mjs --input <pdf> --output <dir>` and `--config <path>`.',
      '',
      '<!-- doc-ref: example reason="filename illustration" -->',
      'See `docs/design/<path>.md` for the illustration.',
      '',
      '```md example',
      '- [example link](example:not-a-file.md)',
      '```',
      '',
      '| Area | Path |',
      '| --- | --- |',
      '| Ingest | `tools/ingest-pipeline/cli.mjs` |',
      '',
    ].join('\n'),
    'docs/logs/2026/12-25.md': [
      '# Log',
      '',
      'Inline code example `[source image](media/a.png)` and `![...](media/imageN.png)` are not links.',
      'Real existing link: [project context](../../context/project-context.md).',
      '',
    ].join('\n'),
    'tools/ingest-pipeline/cli.mjs': '// fixture\n',
  });
  const result = await checkReferences(root, { files: names });
  assert.deepEqual(result.failures, []);
});
