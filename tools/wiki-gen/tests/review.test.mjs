// tests/review.test.mjs — page-level review authority and human diff artifact.
// All fixtures are synthetic; each test copies a fixture into a temp dir.

import assert from 'node:assert/strict';
import { access, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildReviewDiff, lineDiff } from '../lib/diff.mjs';
import { REVIEW_CODES, pageRulingKey, reviewPage } from '../lib/review.mjs';

const fixture = fileURLToPath(new URL('./fixtures/review/corpus', import.meta.url));
const rejectedRuling = fileURLToPath(
  new URL('./fixtures/review/rulings/page-ruling-pages-alpha.yaml', import.meta.url),
);
const PAGE = 'pages/alpha.md';

async function tempWiki(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'wg-review-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  await cp(fixture, path.join(base, 'corpus'), { recursive: true });
  return { base, corpus: path.join(base, 'corpus'), wiki: path.join(base, 'corpus', 'wiki', 'target-a') };
}

async function trustOf(wiki, page = PAGE) {
  const text = await readFile(path.join(wiki, 'wiki-state.yaml'), 'utf8');
  const block = text.split(/^\s*- path: /m).find((chunk) => chunk.startsWith(page));
  assert.ok(block, `no state record for ${page}`);
  return /trust:\s*(\w+)/.exec(block)?.[1];
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

test('pageRulingKey is deterministic and refuses traversal', () => {
  assert.equal(pageRulingKey(PAGE), 'pages-alpha');
  assert.equal(pageRulingKey('pages/../secret.md'), '');
  assert.equal(pageRulingKey('/etc/passwd.md'), '');
  assert.equal(pageRulingKey('pages/alpha.txt'), '');
});

test('review: approved ruling promotes draft to reviewed after a clean gate', async (t) => {
  const { wiki } = await tempWiki(t);
  assert.equal(await trustOf(wiki), 'draft');
  const result = await reviewPage(wiki, PAGE);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.code, null);
  assert.equal(result.verdict, 'approved');
  assert.equal(result.changed, true);
  assert.equal(result.gate.exitCode, 0);
  assert.equal(result.ruling.reviewer, 'human-reviewer');
  assert.deepEqual(result.ruling.claimRefs, ['claim-alpha']);
  assert.equal(await trustOf(wiki), 'reviewed');
  assert.equal(await trustOf(wiki, 'pages/beta.md'), 'draft', 'other pages are untouched');
  // Atomic write: no temp file is left behind.
  assert.equal(await exists(path.join(wiki, '.wiki-state.yaml.tmp')), false);
});

test('review: rejected ruling never changes trust', async (t) => {
  const { wiki } = await tempWiki(t);
  const result = await reviewPage(wiki, PAGE, { rulingPath: rejectedRuling });
  assert.equal(result.ok, false);
  assert.equal(result.code, REVIEW_CODES.rejected);
  assert.equal(result.ruling.status, 'rejected');
  assert.equal(result.changed, false);
  assert.equal(await trustOf(wiki), 'draft');
});

test('review: unsafe page key and unsafe ruling path are refused without escape', async (t) => {
  const { wiki } = await tempWiki(t);
  const before = await readFile(path.join(wiki, 'wiki-state.yaml'), 'utf8');
  const unsafePage = await reviewPage(wiki, '../secret.md');
  assert.equal(unsafePage.ok, false);
  assert.equal(unsafePage.code, REVIEW_CODES.unsafeKey);
  assert.equal(unsafePage.changed, false);

  const unsafePath = await reviewPage(wiki, PAGE, { rulingPath: '../../etc/passwd.yaml' });
  assert.equal(unsafePath.ok, false);
  assert.equal(unsafePath.code, REVIEW_CODES.unsafeKey);
  assert.equal(await readFile(path.join(wiki, 'wiki-state.yaml'), 'utf8'), before);
});

test('review: missing and invalid rulings are refused', async (t) => {
  const { wiki } = await tempWiki(t);
  await rm(path.join(wiki, 'decisions', 'page-ruling-pages-alpha.yaml'));
  const missing = await reviewPage(wiki, PAGE);
  assert.equal(missing.code, REVIEW_CODES.unruled);

  await writeFile(
    path.join(wiki, 'decisions', 'page-ruling-pages-alpha.yaml'),
    'status: approved\nreviewer: ""\nclaimRefs: []\n',
    'utf8',
  );
  const invalid = await reviewPage(wiki, PAGE);
  assert.equal(invalid.code, REVIEW_CODES.invalidRuling);
  assert.equal(await trustOf(wiki), 'draft');
});

test('review: dirty draft gate refuses review and preserves trust', async (t) => {
  const { wiki } = await tempWiki(t);
  const draft = path.join(wiki, 'under_review', 'pages', 'alpha.md');
  await writeFile(draft, `${await readFile(draft, 'utf8')}\nBroken [link](./missing.md).\n`, 'utf8');
  const result = await reviewPage(wiki, PAGE);
  assert.equal(result.ok, false);
  assert.equal(result.code, REVIEW_CODES.dirtyGate);
  assert.equal(result.gate.exitCode, 2);
  assert.ok(result.findings.some((finding) => finding.code === 'WG001'));
  assert.equal(result.changed, false);
  assert.equal(await trustOf(wiki), 'draft');
});

test('diff: writes draft vs published text, changed anchors and needsRuling claims', async (t) => {
  const { wiki } = await tempWiki(t);
  const result = await buildReviewDiff(wiki, PAGE);
  assert.equal(result.ok, true);
  assert.equal(result.rel, 'decisions/pages-alpha-review.md');
  assert.equal(await exists(result.file), true);
  assert.deepEqual(result.anchors, {
    added: ['analyzed://target-a/pdf-page-1#chars=0-98'],
    removed: ['analyzed://target-a/pdf-page-0#chars=0-9'],
  });
  assert.equal(result.needsRuling.length, 1);
  assert.equal(result.needsRuling[0].claimKey, 'claim-alpha');
  assert.equal(result.needsRuling[0].outcome, 'ruled-accepted');

  const text = await readFile(result.file, 'utf8');
  assert.equal(text, result.text);
  assert.match(text, /^# Review diff: pages\/alpha\.md$/m);
  assert.match(text, /^-Published lead\.$/m);
  assert.match(text, /^\+Reviewed lead\.$/m);
  assert.match(text, /- added: analyzed:\/\/target-a\/pdf-page-1#chars=0-98/);
  assert.match(text, /- removed: analyzed:\/\/target-a\/pdf-page-0#chars=0-9/);
  assert.match(text, /^- claim-alpha outcome=ruled-accepted status=stale relocations=unverified$/m);

  // Deterministic: a second build is byte-identical.
  const second = await buildReviewDiff(wiki, PAGE);
  assert.equal(second.text, text);
});

test('lineDiff is deterministic and marks only changed lines', () => {
  assert.deepEqual(lineDiff('a\nb\nc\n', 'a\nx\nc\n'), [' a', '-b', '+x', ' c']);
  assert.deepEqual(lineDiff('', 'new\n'), ['+new']);
});
